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
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type RunPreRunBaseline,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  buildEnemyIntents,
  computePactFactors,
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  resolveBossVictoryRewards,
  resolveEliteTrialVictoryRewards,
} from '../src/sim/battle/combat';
import {
  applyActiveRelicMaxHpMods,
  applyBattleStartRelicAndAffixHooks,
  applyRelicPickupMaxHpMod,
  collectCreatureAffixOnHitOps,
  computeFleeHostilityDelta,
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
  rollDeterministicAffixes,
} from '../src/sim/battle/relics';
import {
  STATUS_CORRODE,
  STATUS_WEAKNESS,
  addStatusStacks,
} from '../src/sim/battle/statuses';
import { isBossPhaseLockedForPact } from '../src/sim/boss/mechanics';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import type { SimSkillEffect, SkillDef } from '../src/sim/types';
import {
  createRun,
  stateHash,
  step,
  type AffixDef,
  type AltarNode,
  type BattleState,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input,
  type Point,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SecretRoomNode,
  type SimEvent,
  type SpeciesDef,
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
    readonly bossHp?: number;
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
    hp: overrides.bossHp ?? p3ThresholdHp,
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
      id: 'relic_wayfarer_pack',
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

// =============================================================================
// [R70-Core-Audit] 6 Core Save & Sim Audit Fixes (RED-first)
// =============================================================================

describe('[R70-Core-Audit] Core Save & Sim red-team audit fixes', () => {
  it('[#1][P1] tightens hadPossiblePartyReplacement: rejects forged pactAttempts=1 P2-shield bypass without a pacted dead zero-shield non-boss add in codex', () => {
    const start3 = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);
    const base3 = buildSynthesizedF5AbyssFumeTurn2P3Save(start3, {
      damageDealt: 100,
      enemyShieldBroken: false,
    });
    const add = base3.battle!.enemies[1]!;

    // 1a. All non-boss adds still alive (hp > 0), yet pactAttempts=1, pactsSucceeded=1, enemyEnrageStacks=0
    const aliveAddBypass: RunState = {
      ...base3,
      stats: { ...base3.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: { ...base3.battle!, pactAttempts: 1, enemyEnrageStacks: 0 },
    };
    const store1a = new MemoryStorage();
    writeHashValidSave(store1a, aliveAddBypass);
    expect(loadRunSave(store1a).status).toBe('corrupted');

    // 1b. Non-boss add dead with hp===0 & shield===0, but codex pactedCount===0 (slain, not pacted)
    const enemiesDeadAdd = base3.battle!.enemies.map((e, idx) =>
      idx === 1 ? { ...e, hp: 0, shield: 0 } : e,
    );
    const boss3 = enemiesDeadAdd[0]!;
    const intentsDeadAdd = buildEnemyIntents(
      enemiesDeadAdd,
      base3.party.members[base3.party.activeIndex],
      2,
      CONTENT_PACK,
      {},
      2,
      base3.party.members,
      0,
      base3.battle!.bossState!,
    );
    const pfDeadAdd = computePactFactors(
      boss3,
      base3.party,
      base3.floorHostility,
      true,
      false,
      2,
      CONTENT_PACK,
      0,
      0,
      [],
      {},
      isBossPhaseLockedForPact(base3.battle!.bossState!, boss3),
    );
    const slainNotPactedBypass: RunState = {
      ...base3,
      stats: { ...base3.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      codex: {
        ...base3.codex,
        entries: {
          ...base3.codex.entries,
          [add.speciesId]: {
            speciesId: add.speciesId,
            seenCount: Math.max(1, base3.codex.entries[add.speciesId]?.seenCount ?? 1),
            pactedCount: 0,
            discoveredAffixes: base3.codex.entries[add.speciesId]?.discoveredAffixes ?? [],
          },
        },
      },
      battle: {
        ...base3.battle!,
        enemies: enemiesDeadAdd,
        enemyIntents: intentsDeadAdd,
        pactAttempts: 1,
        enemyEnrageStacks: 0,
        pactFactors: pfDeadAdd,
      },
    };
    const store1b = new MemoryStorage();
    writeHashValidSave(store1b, slainNotPactedBypass);
    expect(loadRunSave(store1b).status).toBe('corrupted');

    // 1c. Non-boss add hp===0 but shield > 0 (not zeroed by pact) even with valid codex pactedCount===1
    const enemiesShieldedDeadAdd = base3.battle!.enemies.map((e, idx) =>
      idx === 1 ? { ...e, hp: 0, shield: 5 } : e,
    );
    const codexWithPactedAdd = (() => {
      const prev = base3.codex.entries[add.speciesId];
      const entries = {
        ...base3.codex.entries,
        [add.speciesId]: {
          speciesId: add.speciesId,
          seenCount: Math.max(1, prev?.seenCount ?? 1),
          pactedCount: 1,
          discoveredAffixes: prev?.discoveredAffixes ?? [],
        },
      };
      const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
      const globalBonusBp =
        base3.codex.totalSpeciesCount > 0
          ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / base3.codex.totalSpeciesCount))
          : 0;
      return { ...base3.codex, entries, pactedSpeciesCount, globalBonusBp };
    })();
    const shieldedDeadBypass: RunState = {
      ...slainNotPactedBypass,
      codex: codexWithPactedAdd,
      battle: {
        ...slainNotPactedBypass.battle!,
        enemies: enemiesShieldedDeadAdd,
      },
    };
    const store1c = new MemoryStorage();
    writeHashValidSave(store1c, shieldedDeadBypass);
    expect(loadRunSave(store1c).status).toBe('corrupted');
  });

  it('[#2][P1] accepts legal bossP2HasHpPctSkill saves with P2-threshold damageDealt (and 0 damageDealt when P1 also has hp_pct skill) without false rejection', () => {
    const p2HpPctPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3600 } }
          : sk,
      ),
    };
    const p1AndP2HpPctPack: ContentPack = {
      ...p2HpPctPack,
      skills: p2HpPctPack.skills.map((sk) =>
        sk.id === 'corrode_haze'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3600 } }
          : sk.id === 'corrode_spout'
            ? { ...sk, trigger: 'on_turn_end' as const, cost: { type: 'hp_pct' as const, amount: 3600 } }
            : sk,
      ),
    };

    const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], {
      content: p2HpPctPack,
    });
    const boss = start.battle!.enemies[0]!;
    const spec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume!;
    const p2ThresholdHp = Math.max(1, Math.floor((boss.maxHp * spec.phaseThresholdsBp[0]!) / 10000));
    const p3ThresholdHp = Math.max(1, Math.floor((boss.maxHp * spec.phaseThresholdsBp[1]!) / 10000));
    const minP2Damage = Math.max(1, boss.maxHp - p2ThresholdHp);
    expect(minP2Damage).toBeLessThan(boss.maxHp - p3ThresholdHp);

    // 2a. Only P2 has hp_pct skill: damageDealt === maxHp - p2ThresholdHp MUST load 'ok'
    const legalP2Save = buildSynthesizedF5AbyssFumeTurn2P3Save(start, {
      damageDealt: minP2Damage,
      enemyShieldBroken: false,
      content: p2HpPctPack,
    });
    const okP2Store = new MemoryStorage();
    writeHashValidSave(okP2Store, legalP2Save);
    expect(loadRunSave(okP2Store, { content: p2HpPctPack }).status).toBe('ok');

    // Negative guard: strictly below P2 threshold damage MUST still be rejected when P1 lacks hp_pct
    const underP2Save = buildSynthesizedF5AbyssFumeTurn2P3Save(start, {
      damageDealt: Math.max(0, minP2Damage - 1),
      enemyShieldBroken: false,
      content: p2HpPctPack,
    });
    const badP2Store = new MemoryStorage();
    writeHashValidSave(badP2Store, underP2Save);
    expect(loadRunSave(badP2Store, { content: p2HpPctPack }).status).toBe('corrupted');

    // 2b. Both P1 and P2 have hp_pct skill: damageDealt === 0 MUST load 'ok'
    const startP1P2 = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], {
      content: p1AndP2HpPctPack,
    });
    const legalP1P2Save = buildSynthesizedF5AbyssFumeTurn2P3Save(startP1P2, {
      damageDealt: 0,
      enemyShieldBroken: false,
      content: p1AndP2HpPctPack,
    });
    const okP1P2Store = new MemoryStorage();
    writeHashValidSave(okP1P2Store, legalP1P2Save);
    expect(loadRunSave(okP1P2Store, { content: p1AndP2HpPctPack }).status).toBe('ok');

    // 2c. Only P1 has hp_pct skill (P2 phaseSkillIds lack hp_pct):
    // Boss self-damages P1->P2 on Turn 1, then player breaks P2 shield and deals P2->P3 damage (< maxHp - p3ThresholdHp).
    const p1OnlyHpPctPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_haze'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const startP1Only = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], {
      content: p1OnlyHpPctPack,
    });
    const bossP1Only = startP1Only.battle!.enemies[0]!;
    const p2HpP1Only = Math.max(1, Math.floor((bossP1Only.maxHp * spec.phaseThresholdsBp[0]!) / 10000));
    const p3HpP1Only = Math.max(1, Math.floor((bossP1Only.maxHp * spec.phaseThresholdsBp[1]!) / 10000));
    const minP1OnlyDamage = Math.max(1, p2HpP1Only - p3HpP1Only);
    expect(minP1OnlyDamage).toBeLessThan(bossP1Only.maxHp - p3HpP1Only);

    const legalP1OnlySave = buildSynthesizedF5AbyssFumeTurn2P3Save(startP1Only, {
      damageDealt: minP1OnlyDamage,
      enemyShieldBroken: true,
      content: p1OnlyHpPctPack,
    });
    const okP1OnlyStore = new MemoryStorage();
    writeHashValidSave(okP1OnlyStore, legalP1OnlySave);
    expect(loadRunSave(okP1OnlyStore, { content: p1OnlyHpPctPack }).status).toBe('ok');

    // Negative guard: strictly below P2->P3 damage delta MUST still be rejected
    const underP1OnlySave = buildSynthesizedF5AbyssFumeTurn2P3Save(startP1Only, {
      damageDealt: Math.max(0, minP1OnlyDamage - 1),
      enemyShieldBroken: true,
      content: p1OnlyHpPctPack,
    });
    const badP1OnlyStore = new MemoryStorage();
    writeHashValidSave(badP1OnlyStore, underP1OnlySave);
    expect(loadRunSave(badP1OnlyStore, { content: p1OnlyHpPctPack }).status).toBe('corrupted');

    // 2d. Only P3 has hp_pct skill (corrode_briar): boss enters P3 at p3ThresholdHp and self-damages below it
    const p3OnlyHpPctPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_briar'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 1500 } }
          : sk,
      ),
    };
    const startP3Only = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele'], {
      content: p3OnlyHpPctPack,
    });
    const bossP3Only = startP3Only.battle!.enemies[0]!;
    const p3HpP3Only = Math.max(
      1,
      Math.floor((bossP3Only.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    const p3SelfCost = Math.max(1, Math.floor((bossP3Only.maxHp * 1500) / 10000));
    const p3SelfDamagedHp = Math.max(1, p3HpP3Only - p3SelfCost);
    expect(p3SelfDamagedHp).toBeLessThan(p3HpP3Only);
    const minP3OnlyDamage = Math.max(1, bossP3Only.maxHp - p3HpP3Only);

    const legalP3OnlySave = buildSynthesizedF5AbyssFumeTurn2P3Save(startP3Only, {
      damageDealt: minP3OnlyDamage,
      enemyShieldBroken: true,
      bossHp: p3SelfDamagedHp,
      content: p3OnlyHpPctPack,
    });
    const okP3OnlyStore = new MemoryStorage();
    writeHashValidSave(okP3OnlyStore, legalP3OnlySave);
    expect(loadRunSave(okP3OnlyStore, { content: p3OnlyHpPctPack }).status).toBe('ok');

    // Negative guard: strictly below maxHp - p3ThresholdHp MUST still be rejected
    const underP3OnlySave = buildSynthesizedF5AbyssFumeTurn2P3Save(startP3Only, {
      damageDealt: Math.max(0, minP3OnlyDamage - 1),
      enemyShieldBroken: true,
      bossHp: p3SelfDamagedHp,
      content: p3OnlyHpPctPack,
    });
    const badP3OnlyStore = new MemoryStorage();
    writeHashValidSave(badP3OnlyStore, underP3OnlySave);
    expect(loadRunSave(badP3OnlyStore, { content: p3OnlyHpPctPack }).status).toBe('corrupted');

    // 2e. Both P1 (corrode_haze) and P3 (corrode_briar as on_turn_end) have hp_pct skill, while P2 lacks hp_pct:
    // Boss self-damages P1->P2 via active skill and also self-damages below p3ThresholdHp in P3 via EOT skill.
    const p1AndP3HpPctPack: ContentPack = {
      ...p3OnlyHpPctPack,
      skills: p3OnlyHpPctPack.skills.map((sk) =>
        sk.id === 'corrode_haze'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3600 } }
          : sk.id === 'corrode_briar'
            ? { ...sk, trigger: 'on_turn_end' as const, cost: { type: 'hp_pct' as const, amount: 1500 } }
            : sk,
      ),
    };
    const startP1P3 = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], {
      content: p1AndP3HpPctPack,
    });
    const bossP1P3 = startP1P3.battle!.enemies[0]!;
    const p2HpP1P3 = Math.max(1, Math.floor((bossP1P3.maxHp * spec.phaseThresholdsBp[0]!) / 10000));
    const p3HpP1P3 = Math.max(1, Math.floor((bossP1P3.maxHp * spec.phaseThresholdsBp[1]!) / 10000));
    const p1P3SelfCost = Math.max(1, Math.floor((bossP1P3.maxHp * 1500) / 10000));
    const p1P3SelfDamagedHp = Math.max(1, p3HpP1P3 - p1P3SelfCost);
    expect(p1P3SelfDamagedHp).toBeLessThan(p3HpP1P3);
    const minP1P3Damage = Math.max(1, p2HpP1P3 - p3HpP1P3);

    const legalP1P3Save = buildSynthesizedF5AbyssFumeTurn2P3Save(startP1P3, {
      damageDealt: minP1P3Damage,
      enemyShieldBroken: true,
      bossHp: p1P3SelfDamagedHp,
      content: p1AndP3HpPctPack,
    });
    const okP1P3Store = new MemoryStorage();
    writeHashValidSave(okP1P3Store, legalP1P3Save);
    expect(loadRunSave(okP1P3Store, { content: p1AndP3HpPctPack }).status).toBe('ok');

    // Negative guard: strictly below p2ThresholdHp - p3ThresholdHp MUST still be rejected
    const underP1P3Save = buildSynthesizedF5AbyssFumeTurn2P3Save(startP1P3, {
      damageDealt: Math.max(0, minP1P3Damage - 1),
      enemyShieldBroken: true,
      bossHp: p1P3SelfDamagedHp,
      content: p1AndP3HpPctPack,
    });
    const badP1P3Store = new MemoryStorage();
    writeHashValidSave(badP1P3Store, underP1P3Save);
    expect(loadRunSave(badP1P3Store, { content: p1AndP3HpPctPack }).status).toBe('corrupted');
  });

  it('[#3][P1] exempts genuine hadPossiblePartyReplacement from partyCanTriggerMultiBossPhaseOnTurn1 false rejection while blocking codex-only and multi-pact Turn-2 bypasses', () => {
    // Use a ContentPack where the escorted add species (corrode_abyss) has plain skills without Turn-1
    // multi-phase triggers, so genuine replacement is the SOLE reason the Turn-2 P3 save is accepted.
    const plainAddPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: 'test_r68_replaced_on_hit_pierce',
          name: 'test_r68_replaced_on_hit_pierce',
          description: '测试替补受击穿盾反击',
          clan: 'ember',
          element: 'fire',
          target: 'enemy_active',
          trigger: 'on_hit',
          effect: 'damage',
          power: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 40, pierceShield: true }],
        },
      ],
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_abyss'
          ? { ...sp, skillIds: ['seal_etch', 'seal_bulwark', 'seal_rebound'] }
          : sp.id === 'ember_locust'
            ? { ...sp, skillIds: [...sp.skillIds, 'test_r68_replaced_on_hit_pierce'] }
            : sp,
      ),
    };
    const buildPactTurn2Save = (
      starterSpecies: readonly string[],
      pactAttempts: number,
      enemyEnrageStacks: number,
      pactsAttempted = pactAttempts,
    ): RunState => {
      const start = enterF5Boss(20001, 'corrode_fume', starterSpecies, { content: plainAddPack });
      const base = buildSynthesizedF5AbyssFumeTurn2P3Save(start, {
        damageDealt: 100,
        enemyShieldBroken: false,
        content: plainAddPack,
      });
      const add = base.battle!.enemies[1]!;
      const enemiesAfterPact = base.battle!.enemies.map((e, idx) =>
        idx === 1 ? { ...e, hp: 0, shield: 0 } : e,
      );
      const boss = enemiesAfterPact[0]!;
      const patchedParty = {
        ...base.party,
        members: base.party.members.map((m) =>
          m.speciesId === add.speciesId
            ? { ...m, uid: 'beast_0000cafe', level: base.floor, hostility: 0 }
            : m,
        ),
      };
      const intentsAfterPact = buildEnemyIntents(
        enemiesAfterPact,
        patchedParty.members[patchedParty.activeIndex],
        2,
        plainAddPack,
        {},
        2,
        patchedParty.members,
        enemyEnrageStacks,
        base.battle!.bossState!,
      );
      const pfAfterPact = computePactFactors(
        boss,
        patchedParty,
        base.floorHostility,
        true,
        false,
        1,
        plainAddPack,
        0,
        0,
        [],
        {},
        isBossPhaseLockedForPact(base.battle!.bossState!, boss),
      );
      const codexWithPactedAdd = (() => {
        const prev = base.codex.entries[add.speciesId];
        const prevReplaced = base.codex.entries['ember_locust'];
        const entries = {
          ...base.codex.entries,
          [add.speciesId]: {
            speciesId: add.speciesId,
            seenCount: Math.max(1, prev?.seenCount ?? 1),
            pactedCount: 1,
            discoveredAffixes: prev?.discoveredAffixes ?? [],
          },
          ember_locust: {
            speciesId: 'ember_locust',
            seenCount: Math.max(1, prevReplaced?.seenCount ?? 1),
            pactedCount: 1,
            discoveredAffixes: prevReplaced?.discoveredAffixes ?? [],
          },
        };
        const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
        const globalBonusBp =
          base.codex.totalSpeciesCount > 0
            ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / base.codex.totalSpeciesCount))
            : 0;
        return { ...base.codex, entries, pactedSpeciesCount, globalBonusBp };
      })();
      return {
        ...base,
        party: patchedParty,
        stats: {
          ...base.stats,
          damageTaken: Math.max(1, base.stats.damageTaken),
          pactsAttempted: Math.max(2, pactsAttempted),
          pactsSucceeded: 2,
        },
        codex: codexWithPactedAdd,
        battle: {
          ...base.battle!,
          enemies: enemiesAfterPact,
          enemyIntents: intentsAfterPact,
          pactAttempts,
          enemyEnrageStacks,
          pactFactors: pfAfterPact,
        },
      };
    };

    // 3a. Genuine replacement: add.speciesId ('corrode_abyss') IS present in 3-member party,
    // pactAttempts === 1, enemyEnrageStacks === 0 -> MUST load 'ok'.
    const genuineReplacedSave = buildPactTurn2Save(['seal_stele', 'seal_ink', 'corrode_abyss'], 1, 0);
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, genuineReplacedSave);
    expect(loadRunSave(okStore, { content: plainAddPack }).status).toBe('ok');

    // 3b. Negative guard (codex-only / unreplaced party): add.speciesId NOT in party.members -> MUST be 'corrupted'.
    const codexOnlyBypass = buildPactTurn2Save(['seal_stele', 'seal_ink', 'seal_tile'], 1, 0);
    const badCodexOnlyStore = new MemoryStorage();
    writeHashValidSave(badCodexOnlyStore, codexOnlyBypass);
    expect(loadRunSave(badCodexOnlyStore, { content: plainAddPack }).status).toBe('corrupted');

    // 3c. Negative guard (impossible Turn-2 multi-pact): pactAttempts === 2, enemyEnrageStacks === 1 -> MUST be 'corrupted'.
    const multiPactBypass = buildPactTurn2Save(['seal_stele', 'seal_ink', 'corrode_abyss'], 2, 1);
    const badMultiPactStore = new MemoryStorage();
    writeHashValidSave(badMultiPactStore, multiPactBypass);
    expect(loadRunSave(badMultiPactStore, { content: plainAddPack }).status).toBe('corrupted');
  });

  it('[#4][P1] compacts sparse and non-array relics across boss rewards, elite trial rewards, and secret-room / vault / shrine fallback paths', () => {
    const validRelic: RelicInstance = {
      id: 'relic_wayfarer_pack',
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
    const makeAllOwnedSparseRelics = (): readonly RelicInstance[] => {
      const all = CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
      const sp = new Array<RelicInstance>(all.length + 1);
      for (let i = 0; i < all.length; i += 1) {
        sp[i + 1] = all[i]!;
      }
      return sp;
    };
    const assertDenseCleanRelics = (relics: readonly RelicInstance[], expectedLen: number): void => {
      expect(Array.isArray(relics)).toBe(true);
      expect(relics).toHaveLength(expectedLen);
      for (let i = 0; i < relics.length; i += 1) {
        expect(i in relics).toBe(true);
        expect(relics[i]).toBeDefined();
        expect(relics[i]).not.toBeNull();
        expect(typeof relics[i]?.id).toBe('string');
        expect(relics[i]!.id.trim().length).toBeGreaterThan(0);
      }
    };

    // 4a. combat.ts: resolveBossVictoryRewards with sparse relics, null relics, and fallback/final-floor early exit
    const bossRun = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele']);
    const bossState = bossRun.battle!.bossState!;
    const bossSparseEvents: SimEvent[] = [];
    const bossSparseRes = resolveBossVictoryRewards({
      bossState,
      party: bossRun.party,
      relics: makeSparseRelics(),
      rngState: bossRun.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: bossRun.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: bossSparseEvents,
      content: CONTENT_PACK,
      dungeon: bossRun.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(bossSparseRes.relics, 2);
    expect(bossSparseRes.relics[0]).toEqual(validRelic);

    const bossNullEvents: SimEvent[] = [];
    const bossNullRes = resolveBossVictoryRewards({
      bossState,
      party: bossRun.party,
      relics: null as unknown as readonly RelicInstance[],
      rngState: bossRun.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: bossRun.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: bossNullEvents,
      content: CONTENT_PACK,
      dungeon: bossRun.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(bossNullRes.relics, 1);

    const bossFinalFloorEvents: SimEvent[] = [];
    const bossFinalFloorRes = resolveBossVictoryRewards({
      bossState,
      party: bossRun.party,
      relics: makeSparseRelics(),
      rngState: bossRun.rngState,
      floor: 5,
      maxFloors: 5,
      floorHostility: bossRun.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: bossFinalFloorEvents,
      content: CONTENT_PACK,
      dungeon: bossRun.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(bossFinalFloorRes.relics, 1);
    expect(bossFinalFloorRes.relics[0]).toEqual(validRelic);

    // 4b. combat.ts: resolveEliteTrialVictoryRewards with sparse relics, null relics, and early-exit/sigil paths
    const trialBase = createRun(70401, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const trialSparseRes = resolveEliteTrialVictoryRewards({
      battle: {
        eliteTrialId: 'trial_r70_sparse',
        eliteTrialKind: 'iron_gauntlet',
        eliteTrialRewardKind: 'rare_relic',
      },
      seed: trialBase.seed,
      floor: 2,
      floorHostility: trialBase.floorHostility,
      dungeon: trialBase.dungeon,
      party: trialBase.party,
      relics: makeSparseRelics(),
      events: [],
      content: CONTENT_PACK,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(trialSparseRes.relics, 2);
    expect(trialSparseRes.relics[0]).toEqual(validRelic);

    const trialNullRes = resolveEliteTrialVictoryRewards({
      battle: {
        eliteTrialId: 'trial_r70_null',
        eliteTrialKind: 'iron_gauntlet',
        eliteTrialRewardKind: 'rare_relic',
      },
      seed: trialBase.seed,
      floor: 2,
      floorHostility: trialBase.floorHostility,
      dungeon: trialBase.dungeon,
      party: trialBase.party,
      relics: null as unknown as readonly RelicInstance[],
      events: [],
      content: CONTENT_PACK,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(trialNullRes.relics, 1);

    const trialSigilRes = resolveEliteTrialVictoryRewards({
      battle: {
        eliteTrialId: 'trial_r70_sigil',
        eliteTrialKind: 'ember_crucible',
        eliteTrialRewardKind: 'high_bond_sigil',
      },
      seed: trialBase.seed,
      floor: 2,
      floorHostility: trialBase.floorHostility,
      dungeon: trialBase.dungeon,
      party: trialBase.party,
      relics: makeSparseRelics(),
      events: [],
      content: CONTENT_PACK,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(trialSigilRes.relics, 1);
    expect(trialSigilRes.relics[0]).toEqual(validRelic);

    // 4c. index.ts: claimSecretRoom shrine_alcove & fallback branches with sparse relics
    const srBase = createRun(70402, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
    });
    const srPos = srBase.dungeon.playerPos;
    const shrineAlcoveRoom: SecretRoomNode = {
      id: 'sr_r70_shrine_alcove',
      kind: 'shrine_alcove',
      pos: srPos,
      crackedWallPos: { x: Math.max(0, srPos.x - 1), y: srPos.y },
      chamberTiles: [srPos],
      revealed: true,
      claimed: false,
    };
    const srAlcoveNext = step(
      {
        ...srBase,
        secretRoomMode: true,
        relics: makeSparseRelics(),
        dungeon: {
          ...srBase.dungeon,
          encounters: srBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: srBase.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
          secretRooms: [shrineAlcoveRoom],
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(srAlcoveNext.relics, 1);
    expect(srAlcoveNext.relics[0]).toEqual(validRelic);

    // 4d. index.ts: handleChooseVault fallback (all relics owned) & leave with sparse relics
    const vaultBase = createRun(70403, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      vaultMode: true,
    });
    const vPos = vaultBase.dungeon.playerPos;
    const vaultNode: VaultNode = {
      id: 'vault_r70_fallback',
      pos: vPos,
      opened: false,
      alertRadius: 4,
    };
    const vaultFallbackNext = step(
      {
        ...vaultBase,
        vaultMode: true,
        pendingVaultId: vaultNode.id,
        relics: makeAllOwnedSparseRelics(),
        dungeon: {
          ...vaultBase.dungeon,
          encounters: vaultBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          vaults: [vaultNode],
        },
      },
      { type: 'choose_vault', choice: 'skim' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(vaultFallbackNext.relics, CONTENT_PACK.relics.length);

    const vaultLeaveNext = step(
      {
        ...vaultBase,
        vaultMode: true,
        pendingVaultId: vaultNode.id,
        relics: makeSparseRelics(),
        dungeon: {
          ...vaultBase.dungeon,
          encounters: vaultBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          vaults: [vaultNode],
        },
      },
      { type: 'choose_vault', choice: 'leave' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(vaultLeaveNext.relics, 1);

    // 4e. index.ts: applyShrineBlessing fallback (all relics owned) with sparse relics
    const shrineBase = createRun(70404, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: false,
    });
    const shrine = shrineBase.dungeon.shrines[0]!;
    const shrineFallbackNext = step(
      {
        ...shrineBase,
        relics: makeAllOwnedSparseRelics(),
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
    assertDenseCleanRelics(shrineFallbackNext.relics, CONTENT_PACK.relics.length);

    // 4f. index.ts: choose_reward (acquireExploreRelic) with sparse holes and malformed {} entry
    const rewardBase = createRun(70405, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      battleRewardMode: true,
    });
    const extraRelicId = CONTENT_PACK.relics.find((r) => r.id !== validRelic.id)!.id;
    const rewardNext = step(
      {
        ...rewardBase,
        battleRewardMode: true,
        relics: makeSparseRelics(),
        pendingBattleReward: {
          encounterId: 'enc_r70_sparse_reward',
          source: 'elite',
          relicIds: [extraRelicId],
        },
      },
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(rewardNext.relics, 2);
    expect(rewardNext.relics[0]).toEqual(validRelic);
    expect(rewardNext.relics[1]?.id).toBe(extraRelicId);

    const rewardAlreadyHeldNext = step(
      {
        ...rewardBase,
        battleRewardMode: true,
        relics: makeSparseRelics(),
        pendingBattleReward: {
          encounterId: 'enc_r70_sparse_held',
          source: 'elite',
          relicIds: [validRelic.id],
        },
      },
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(rewardAlreadyHeldNext.relics, 1);
    expect(rewardAlreadyHeldNext.relics[0]).toEqual(validRelic);

    // 4g. index.ts: handleChooseAltar (charge_pact null/sparse + fallback + leave/vitality/sight sparse)
    const altarBase = createRun(70406, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      altarMode: true,
    });
    const aPos = altarBase.dungeon.playerPos;
    const makeAltarNode = (id: string, kind: AltarNode['kind']): AltarNode => ({
      id,
      pos: aPos,
      kind,
      used: false,
      hpCostPct: 20,
    });
    const chargeAltar = makeAltarNode('altar_r70_charge', 'charge_pact');
    const altarNullNext = step(
      {
        ...altarBase,
        altarMode: true,
        pendingAltarId: chargeAltar.id,
        relics: null as unknown as readonly RelicInstance[],
        dungeon: {
          ...altarBase.dungeon,
          encounters: altarBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          altars: [chargeAltar],
        },
      },
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(altarNullNext.relics, 1);

    const altarSparseNext = step(
      {
        ...altarBase,
        altarMode: true,
        pendingAltarId: chargeAltar.id,
        relics: makeSparseRelics(),
        dungeon: {
          ...altarBase.dungeon,
          encounters: altarBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          altars: [chargeAltar],
        },
      },
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(altarSparseNext.relics, 2);
    expect(altarSparseNext.relics[0]).toEqual(validRelic);

    const altarFallbackNext = step(
      {
        ...altarBase,
        altarMode: true,
        pendingAltarId: chargeAltar.id,
        relics: makeAllOwnedSparseRelics(),
        dungeon: {
          ...altarBase.dungeon,
          encounters: altarBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          altars: [chargeAltar],
        },
      },
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(altarFallbackNext.relics, CONTENT_PACK.relics.length);

    const altarLeaveNext = step(
      {
        ...altarBase,
        altarMode: true,
        pendingAltarId: chargeAltar.id,
        relics: makeSparseRelics(),
        dungeon: {
          ...altarBase.dungeon,
          encounters: altarBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          altars: [chargeAltar],
        },
      },
      { type: 'choose_altar', choice: 'leave' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(altarLeaveNext.relics, 1);

    const vitalityAltar = makeAltarNode('altar_r70_vitality', 'vitality_pact');
    const altarVitalityNext = step(
      {
        ...altarBase,
        altarMode: true,
        pendingAltarId: vitalityAltar.id,
        relics: makeSparseRelics(),
        dungeon: {
          ...altarBase.dungeon,
          encounters: altarBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          altars: [vitalityAltar],
        },
      },
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(altarVitalityNext.relics, 1);
    expect(altarVitalityNext.relics[0]).toEqual(validRelic);

    const sightAltar = makeAltarNode('altar_r70_sight', 'sight_pact');
    const altarSightNext = step(
      {
        ...altarBase,
        altarMode: true,
        pendingAltarId: sightAltar.id,
        relics: makeSparseRelics(),
        dungeon: {
          ...altarBase.dungeon,
          encounters: altarBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          altars: [sightAltar],
        },
      },
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(altarSightNext.relics, 1);
    expect(altarSightNext.relics[0]).toEqual(validRelic);

    // 4h. index.ts: claimShrine (shrineChoiceMode: true) with sparse relics, malformed {}, & blank/whitespace id objects
    const shrineChoiceBase = createRun(70407, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const scShrine = shrineChoiceBase.dungeon.shrines[0]!;
    const malformedRelicList = [
      {} as unknown as RelicInstance,
      { id: '' } as unknown as RelicInstance,
      { id: '   ' } as unknown as RelicInstance,
      validRelic,
    ];
    const shrineChoiceNext = step(
      {
        ...shrineChoiceBase,
        shrineChoiceMode: true,
        relics: malformedRelicList,
        dungeon: {
          ...shrineChoiceBase.dungeon,
          playerPos: scShrine.pos,
          encounters: shrineChoiceBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: shrineChoiceBase.dungeon.shrines.map((s) =>
            s.id === scShrine.id ? { ...s, claimed: false } : { ...s, claimed: true },
          ),
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
    assertDenseCleanRelics(shrineChoiceNext.relics, 1);
    expect(shrineChoiceNext.relics[0]).toEqual(validRelic);

    // 4i. combat.ts: compactRelicList strips malformed {} and empty/whitespace id relics
    const bossMalformedRes = resolveBossVictoryRewards({
      bossState,
      party: bossRun.party,
      relics: malformedRelicList,
      rngState: bossRun.rngState,
      floor: 5,
      maxFloors: 5,
      floorHostility: bossRun.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: [],
      content: CONTENT_PACK,
      dungeon: bossRun.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(bossMalformedRes.relics, 1);
    expect(bossMalformedRes.relics[0]).toEqual(validRelic);

    const trialBlankIdRes = resolveEliteTrialVictoryRewards({
      battle: {
        eliteTrialId: 'trial_r70_blank_id',
        eliteTrialKind: 'ember_crucible',
        eliteTrialRewardKind: 'high_bond_sigil',
      },
      seed: trialBase.seed,
      floor: 2,
      floorHostility: trialBase.floorHostility,
      dungeon: trialBase.dungeon,
      party: trialBase.party,
      relics: [
        { id: '   ' } as unknown as RelicInstance,
        { id: '' } as unknown as RelicInstance,
        validRelic,
      ],
      events: [],
      content: CONTENT_PACK,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertDenseCleanRelics(trialBlankIdRes.relics, 1);
    expect(trialBlankIdRes.relics[0]).toEqual(validRelic);
  });

  it('[#5][P2] tightens triggeredEffectCanCauseTurn1EotDamage to actual relics.ts apply_status hooks and empty triggerStatusId', () => {
    const runRelicCase = (
      relicId: string,
      effect: ContentPack['relics'][number]['effects'][number],
    ): ReturnType<typeof loadRunSave>['status'] => {
      const pack: ContentPack = {
        ...CONTENT_PACK,
        relics: [
          ...CONTENT_PACK.relics,
          {
            id: relicId,
            name: 'Audit Test Relic',
            description: 'Audit test relic',
            category: 'combat',
            rarity: 'common',
            synergyTags: ['corrode'],
            upsideSummary: 'test',
            downsideSummary: 'none',
            effects: [effect],
          },
        ],
      };
      const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], {
        content: pack,
      });
      const save = buildSynthesizedF5AbyssFumeTurn2P3Save(
        {
          ...start,
          relics: [
            {
              id: relicId,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
        },
        { damageDealt: 100, enemyShieldBroken: true, content: pack },
      );
      const store = new MemoryStorage();
      writeHashValidSave(store, save);
      return loadRunSave(store, { content: pack }).status;
    };

    const runAffixCase = (
      effect: NonNullable<ContentPack['affixes'][number]['effects']>[number],
    ): ReturnType<typeof loadRunSave>['status'] => {
      const targetAffixId = 'affix_night_stride';
      const pack: ContentPack = {
        ...CONTENT_PACK,
        affixes: CONTENT_PACK.affixes.map((a) =>
          a.id === targetAffixId
            ? {
                id: targetAffixId,
                name: 'Audit Test Affix',
                description: 'Audit test affix',
                rarity: 'common' as const,
                effects: [effect],
              }
            : a,
        ),
      };
      const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], {
        content: pack,
      });
      const partyWithAffix = start.party.members.map((m, idx) =>
        idx === 0 ? { ...m, affixes: [targetAffixId] } : m,
      );
      const save = buildSynthesizedF5AbyssFumeTurn2P3Save(start, {
        damageDealt: 100,
        enemyShieldBroken: true,
        partyMembers: partyWithAffix,
        content: pack,
      });
      const store = new MemoryStorage();
      writeHashValidSave(store, save);
      return loadRunSave(store, { content: pack }).status;
    };

    // 5a. Non-executing relic hook (on_break / on_turn_end) with apply_status corrode -> MUST reject
    expect(
      runRelicCase('relic_r70_on_break_corrode', {
        hook: 'on_break',
        op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
      }),
    ).toBe('corrupted');

    // 5b. on_hit relic with non-empty triggerStatusId ('vulnerable') -> only adds bonus stacks, NEVER applies corrode -> MUST reject
    expect(
      runRelicCase('relic_r70_triggered_bonus_only', {
        hook: 'on_hit',
        triggerStatusId: 'vulnerable',
        op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
      }),
    ).toBe('corrupted');

    // 5c. Affix on_battle_start apply_status corrode -> relics.ts only runs add_shield for affix on_battle_start -> MUST reject
    expect(
      runAffixCase({
        hook: 'on_battle_start',
        op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
      }),
    ).toBe('corrupted');

    // 5d. Affix on_hit with non-empty triggerStatusId ('vulnerable') -> bonus-only -> MUST reject
    expect(
      runAffixCase({
        hook: 'on_hit',
        triggerStatusId: 'vulnerable',
        op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
      }),
    ).toBe('corrupted');

    // 5e. Positive controls: real executing hooks MUST load 'ok'
    expect(
      runRelicCase('relic_r70_battle_start_corrode', {
        hook: 'on_battle_start',
        op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
      }),
    ).toBe('ok');
    expect(
      runRelicCase('relic_r70_battle_start_echo', {
        hook: 'on_battle_start',
        op: { op: 'apply_status', statusId: 'pending_echo', stacks: 1, duration: 2, target: 'self' },
      }),
    ).toBe('ok');
    expect(
      runAffixCase({
        hook: 'on_hit',
        op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
      }),
    ).toBe('ok');
  });

  it('[#6][P2] binds clear_adds pact_resolved to matching pact_attempted targetUid/chanceBp and rejects { succeeded: false, enraged: false } in isValidSimEvent', () => {
    // 6a. isValidSimEvent rejects { succeeded: false, enraged: false }
    const normalBattle = enterFirstNormalBattle(70601);
    const enemy = normalBattle.battle!.enemies[0]!;
    const nonEnragedFailedPact: RunState = {
      ...normalBattle,
      stats: { ...normalBattle.stats, pactsAttempted: 1, pactsSucceeded: 0 },
      battle: { ...normalBattle.battle!, pactAttempts: 1 },
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: enemy.speciesId,
          targetUid: enemy.uid,
          chanceBp: 4000,
        },
        {
          type: 'pact_resolved',
          speciesId: enemy.speciesId,
          succeeded: false,
          chanceBp: 4000,
          enraged: false,
        },
      ],
    };
    const store6a = new MemoryStorage();
    writeHashValidSave(store6a, nonEnragedFailedPact);
    expect(loadRunSave(store6a).status).toBe('corrupted');

    // 6b. clear_adds pact_resolved binding to pact_attempted.targetUid & chanceBp on genuine add-pact state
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
        cand.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
        )
      ) {
        genuineAddPactState = cand;
        break;
      }
    }
    expect(genuineAddPactState).not.toBeNull();
    const bossUid = genuineAddPactState!.battle!.bossState!.bossUid;

    // Mutate ONLY pact_attempted.targetUid -> bossUid (must reject!)
    const bossTargetUidSpoof: RunState = {
      ...genuineAddPactState!,
      lastEvents: genuineAddPactState!.lastEvents.map((ev) =>
        ev.type === 'pact_attempted' ? { ...ev, targetUid: bossUid } : ev,
      ),
    };
    const store6b1 = new MemoryStorage();
    writeHashValidSave(store6b1, bossTargetUidSpoof);
    expect(loadRunSave(store6b1).status).toBe('corrupted');

    // Mutate ONLY pact_attempted.targetUid -> nonexistent ghost UID (must reject!)
    const ghostTargetUidSpoof: RunState = {
      ...genuineAddPactState!,
      lastEvents: genuineAddPactState!.lastEvents.map((ev) =>
        ev.type === 'pact_attempted' ? { ...ev, targetUid: 'enemy_ghost_r70' } : ev,
      ),
    };
    const store6b2 = new MemoryStorage();
    writeHashValidSave(store6b2, ghostTargetUidSpoof);
    expect(loadRunSave(store6b2).status).toBe('corrupted');

    // Mutate ONLY pact_attempted.chanceBp so it disagrees with pact_resolved.chanceBp (must reject!)
    const mismatchedChanceSpoof: RunState = {
      ...genuineAddPactState!,
      lastEvents: genuineAddPactState!.lastEvents.map((ev) =>
        ev.type === 'pact_attempted'
          ? { ...ev, chanceBp: ev.chanceBp === 9999 ? 9998 : 9999 }
          : ev,
      ),
    };
    const store6b3 = new MemoryStorage();
    writeHashValidSave(store6b3, mismatchedChanceSpoof);
    expect(loadRunSave(store6b3).status).toBe('corrupted');
  });
});

// =============================================================================
// [R71][P0/P1] Custom ContentPack save validation & relic list normalization / sparse content.relics guards
// =============================================================================

describe('[R71] core audit fixes: custom ContentPack save validation + relic compact/trim/dedup & sparse content.relics', () => {
  it('[#1][P0] saves and loads custom ContentPack runs (custom speciesId, custom affix with pactBonusBp & oncePerBattle, overridden basePactBp/bondCondition, boss baseStats, preRunBaseline)', () => {
    const customSpeciesId = 'custom_r71_glimmer_moth';
    const customAffixId = 'affix_r71_oath_seal';
    const baseMoss = CONTENT_PACK.species.find((sp) => sp.id === 'corrode_moss')!;
    const customSpecies: SpeciesDef = {
      id: customSpeciesId,
      name: '微光蛾',
      title: '幽鸣·游击',
      description: '测试自定义物种（弱点：火）',
      element: 'water',
      clan: 'echo',
      rarity: 'common',
      preferredRow: 'front',
      baseStats: { maxHp: 64, atk: 16, def: 8, spd: 12 },
      startingShield: 6,
      basePactBp: 4200,
      skillIds: ['echo_bell', 'echo_lullaby'],
      baseHostility: 10,
      bondCondition: { kind: 'min_weakness', value: 2 },
      visualSeed: 71001,
      silhouetteId: 'echo_skirmisher',
      accentToken: 'clan_echo_water',
    };
    const customAffix: AffixDef = {
      id: customAffixId,
      name: '契印初鸣',
      description: '自定义测试词条：契约概率+6%，首击附易伤（每战一次）',
      rarity: 'uncommon',
      statMod: { pactBonusBp: 600 },
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          op: { op: 'apply_status', statusId: 'vulnerable', stacks: 1, duration: 2, target: 'enemy' },
        },
      ],
    };

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      species: [
        ...CONTENT_PACK.species.map((sp) => {
          if (sp.id === 'corrode_moss') {
            return {
              ...sp,
              basePactBp: 5500,
              bondCondition: { kind: 'hp_below_pct' as const, value: 60 },
            };
          }
          if (sp.id === 'corrode_fume') {
            return {
              ...sp,
              baseStats: { ...sp.baseStats, spd: 4, def: 2 },
            };
          }
          return sp;
        }),
        customSpecies,
      ],
      affixes: [...CONTENT_PACK.affixes, customAffix],
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: customSpeciesId,
          weight: 50,
          tier: 'common',
        },
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: baseMoss.id,
          weight: 50,
          tier: 'common',
        },
        ...CONTENT_PACK.encounters.filter((e) => e.floorMin > 1),
      ],
    };

    // 1a. Explore state with custom starter species + custom affix + custom encounter node + preRunBaseline
    const rawExploreRun = createRun(71001, {
      starterParty: [
        { speciesId: customSpeciesId, affixes: [customAffixId] },
        { speciesId: 'seal_stele' },
      ],
      content: customPack,
      maxFloors: 5,
    });
    const firstEnc = rawExploreRun.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
    expect(firstEnc).toBeDefined();
    const exploreRun: RunState = {
      ...rawExploreRun,
      dungeon: {
        ...rawExploreRun.dungeon,
        encounters: rawExploreRun.dungeon.encounters.map((e, idx) =>
          idx === 0 ? { ...e, speciesId: customSpeciesId } : e,
        ),
      },
    };
    const exploreStorage = new MemoryStorage();
    const exploreSave = saveRunState(exploreRun, exploreStorage, undefined, {
      content: customPack,
      preRunBaseline: {
        bestFloor: 1,
        unlockedRelicIds: [],
        unboundStarterIds: [customSpeciesId],
      },
    });
    expect(exploreSave).toEqual({ ok: true });
    const exploreLoad = loadRunSave(exploreStorage, { content: customPack });
    expect(exploreLoad.status).toBe('ok');
    if (exploreLoad.status === 'ok') {
      expect(exploreLoad.data.preRunBaseline?.unboundStarterIds).toEqual([customSpeciesId]);
    }

    // 1b. Battle state Turn 1 against custom species (checks isValidCreatureInstance, Turn-1 bondCondition, pactFactors basePactBp/bondCondition/affix pactBonusBp)
    const customEnc = exploreRun.dungeon.encounters[0]!;
    const { from: customFrom, dir: customDir } = findAdjacentMoveToTarget(
      exploreRun.dungeon,
      customEnc.pos,
    );
    const customBattleT1 = step(
      {
        ...exploreRun,
        dungeon: { ...exploreRun.dungeon, playerPos: customFrom },
      },
      { type: 'move', dir: customDir },
      customPack,
    );
    expect(customBattleT1.phase).toBe('battle');
    expect(customBattleT1.battle?.enemies[0]?.speciesId).toBe(customSpeciesId);
    expect(customBattleT1.battle?.pactFactors.breakdown.baseBp).toBe(4200);
    expect(customBattleT1.battle?.pactFactors.bondCondition).toEqual({
      kind: 'min_weakness',
      value: 2,
    });
    expect(customBattleT1.battle?.pactFactors.breakdown.bonusBp).toBe(600);

    const battleT1Storage = new MemoryStorage();
    expect(saveRunState(customBattleT1, battleT1Storage, undefined, { content: customPack })).toEqual({
      ok: true,
    });
    expect(loadRunSave(battleT1Storage, { content: customPack }).status).toBe('ok');

    // 1c. Battle state Turn 2 after consuming custom affix's oncePerBattle: true trigger (checks isValidCanonicalOnceKeyEntry)
    const leadUid = customBattleT1.party.members[0]!.uid;
    const expectedOnceKey = `${leadUid}:affix:${customAffixId}:0`;
    const durableBattleT1: RunState = {
      ...customBattleT1,
      battle: {
        ...customBattleT1.battle!,
        enemies: customBattleT1.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 200, maxHp: 200 } : e,
        ),
      },
    };
    const customBattleT2 = step(
      durableBattleT1,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      customPack,
    );
    expect(customBattleT2.phase).toBe('battle');
    expect(customBattleT2.battle?.triggeredOnceKeys).toContain(expectedOnceKey);

    const battleT2Storage = new MemoryStorage();
    expect(saveRunState(customBattleT2, battleT2Storage, undefined, { content: customPack })).toEqual({
      ok: true,
    });
    expect(loadRunSave(battleT2Storage, { content: customPack }).status).toBe('ok');

    // 1d. Battle against existing species with overridden basePactBp & bondCondition in customPack
    const mossExplore: RunState = {
      ...rawExploreRun,
      dungeon: {
        ...rawExploreRun.dungeon,
        encounters: rawExploreRun.dungeon.encounters.map((e, idx) =>
          idx === 0 ? { ...e, speciesId: 'corrode_moss' } : e,
        ),
      },
    };
    const mossEnc = mossExplore.dungeon.encounters[0]!;
    const { from: mossFrom, dir: mossDir } = findAdjacentMoveToTarget(
      mossExplore.dungeon,
      mossEnc.pos,
    );
    const mossBattle = step(
      {
        ...mossExplore,
        dungeon: { ...mossExplore.dungeon, playerPos: mossFrom },
      },
      { type: 'move', dir: mossDir },
      customPack,
    );
    expect(mossBattle.phase).toBe('battle');
    expect(mossBattle.battle?.pactFactors.breakdown.baseBp).toBe(5500);
    expect(mossBattle.battle?.pactFactors.bondCondition).toEqual({
      kind: 'hp_below_pct',
      value: 60,
    });
    const mossStorage = new MemoryStorage();
    expect(saveRunState(mossBattle, mossStorage, undefined, { content: customPack })).toEqual({
      ok: true,
    });
    expect(loadRunSave(mossStorage, { content: customPack }).status).toBe('ok');

    // 1e. Floor-5 Boss Phase 2 with overridden baseStats.spd/def in customPack (checks isValidBossBattleStateForSave)
    const customBossStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['echo_well', 'seal_stele', 'corrode_rust'],
      { content: customPack },
    );
    const customBossLead = customBossStart.battle!.enemies[0]!;
    const p2TriggerBattle: RunState = {
      ...customBossStart,
      battle: {
        ...customBossStart.battle!,
        enemies: customBossStart.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: Math.max(1, Math.floor((e.maxHp * 7200) / 10000)),
                shield: 0,
              }
            : e,
        ),
      },
    };
    const customBossP2 = step(
      p2TriggerBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      customPack,
    );
    expect(customBossP2.phase).toBe('battle');
    expect(customBossP2.battle?.bossState?.phase).toBe(2);
    expect(customBossP2.battle?.enemies[0]?.spd).toBeLessThan(
      CONTENT_PACK.species.find((sp) => sp.id === 'corrode_fume')!.baseStats.spd,
    );
    expect(customBossLead.spd).toBeLessThanOrEqual(5);
    const customBossStorage = new MemoryStorage();
    expect(saveRunState(customBossP2, customBossStorage, undefined, { content: customPack })).toEqual(
      { ok: true },
    );
    expect(loadRunSave(customBossStorage, { content: customPack }).status).toBe('ok');
  });

  it('[#2a][P1] trims and deduplicates dirty/whitespace state.relics across Boss trophy, Vault, Shrine, and acquireExploreRelic without duplicate grants, producing save-valid states', () => {
    const lanternDef = CONTENT_PACK.relics.find((r) => r.id === 'relic_night_lantern')!;
    const mistLanternDef = CONTENT_PACK.relics.find((r) => r.id === 'relic_mist_lantern')!;
    const mirrorDef = CONTENT_PACK.relics.find((r) => r.id === 'relic_fracture_mirror')!;
    const customLanternDef: RelicDef = { ...lanternDef, id: 'relic_lantern', rarity: 'rare' };

    const makeDirtyRelics = (id: string): readonly RelicInstance[] => [
      { id: ` ${id} `, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: `  ${id}\t`, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];

    const assertUniqueTrimmedRelics = (relics: readonly RelicInstance[]): void => {
      const seen = new Set<string>();
      for (let i = 0; i < relics.length; i += 1) {
        expect(i in relics).toBe(true);
        const r = relics[i]!;
        expect(r.id).toBe(r.id.trim());
        expect(r.id.length).toBeGreaterThan(0);
        expect(seen.has(r.id)).toBe(false);
        seen.add(r.id);
      }
    };

    // Single-relic pack containing ONLY `relic_lantern` (rare) so any non-trimmed heldIds check would re-award it!
    const singleLanternPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [customLanternDef],
    };
    const twoRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [customLanternDef, mirrorDef],
    };

    // 2a-1. Boss trophy reward: never re-awards 'relic_lantern' when held as ' relic_lantern ' + duplicate
    const bossRunBase = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele']);
    const bossState = bossRunBase.battle!.bossState!;
    const bossNoDupEvents: SimEvent[] = [];
    const bossNoDupRes = resolveBossVictoryRewards({
      bossState,
      party: bossRunBase.party,
      relics: makeDirtyRelics('relic_lantern'),
      rngState: bossRunBase.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: bossRunBase.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: bossNoDupEvents,
      content: singleLanternPack,
      dungeon: bossRunBase.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertUniqueTrimmedRelics(bossNoDupRes.relics);
    expect(bossNoDupRes.relics.map((r) => r.id)).toEqual(['relic_lantern']);
    const bossNoDupEv = bossNoDupEvents.find((ev) => ev.type === 'boss_defeated');
    expect(bossNoDupEv?.type === 'boss_defeated' && bossNoDupEv.relicRewardGranted).toBe(false);

    // Boss trophy with 2 relics: awards the OTHER relic, compacts dirty relics, and passes save/load!
    const bossAwardEvents: SimEvent[] = [];
    const bossAwardRes = resolveBossVictoryRewards({
      bossState,
      party: bossRunBase.party,
      relics: makeDirtyRelics('relic_mist_lantern'),
      rngState: bossRunBase.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: bossRunBase.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: bossAwardEvents,
      content: { ...CONTENT_PACK, relics: [mistLanternDef, mirrorDef] },
      dungeon: bossRunBase.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    assertUniqueTrimmedRelics(bossAwardRes.relics);
    expect(bossAwardRes.relics.map((r) => r.id)).toEqual([
      'relic_mist_lantern',
      'relic_fracture_mirror',
    ]);
    // Verify boss victory explore state with compacted relics passes saveRunState + loadRunSave
    const bossExploreBase = createRun(71201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const bossSaveState: RunState = {
      ...bossExploreBase,
      relics: bossAwardRes.relics,
    };
    const bossSaveStore = new MemoryStorage();
    expect(saveRunState(bossSaveState, bossSaveStore)).toEqual({ ok: true });
    expect(loadRunSave(bossSaveStore).status).toBe('ok');

    // 2a-2. Vault (skim & plunder): trims/dedups dirty ' relic_lantern ', never re-awards it, passes save/load
    let realVaultBase: RunState | null = null;
    for (let seed = 71210; seed < 71260; seed += 1) {
      const cand = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        vaultMode: true,
      });
      if ((cand.dungeon.vaults?.length ?? 0) > 0) {
        realVaultBase = cand;
        break;
      }
    }
    expect(realVaultBase).not.toBeNull();
    const realVault = realVaultBase!.dungeon.vaults![0]!;
    const vaultMove = findAdjacentMoveToTarget(realVaultBase!.dungeon, realVault.pos);
    const atVault = step(
      {
        ...realVaultBase!,
        dungeon: {
          ...realVaultBase!.dungeon,
          playerPos: vaultMove.from,
          encounters: realVaultBase!.dungeon.encounters.map((e) =>
            e.tier === 'boss' ? e : { ...e, resolved: true },
          ),
        },
      },
      { type: 'move', dir: vaultMove.dir },
      CONTENT_PACK,
    );
    expect(atVault.pendingVaultId).toBe(realVault.id);
    const vaultStateSingle: RunState = {
      ...atVault,
      relics: makeDirtyRelics('relic_lantern'),
    };
    const vaultNoDupPlunder = step(
      vaultStateSingle,
      { type: 'choose_vault', choice: 'plunder' },
      singleLanternPack,
    );
    assertUniqueTrimmedRelics(vaultNoDupPlunder.relics);
    expect(vaultNoDupPlunder.relics.map((r) => r.id)).toEqual(['relic_lantern']);
    const vaultStore1 = new MemoryStorage();
    expect(
      saveRunState(vaultNoDupPlunder, vaultStore1, undefined, { content: singleLanternPack }),
    ).toEqual({ ok: true });
    expect(loadRunSave(vaultStore1, { content: singleLanternPack }).status).toBe('ok');

    const vaultAwardNext = step(
      vaultStateSingle,
      { type: 'choose_vault', choice: 'plunder' },
      twoRelicPack,
    );
    assertUniqueTrimmedRelics(vaultAwardNext.relics);
    expect(vaultAwardNext.relics.map((r) => r.id)).toEqual([
      'relic_lantern',
      'relic_fracture_mirror',
    ]);
    const vaultStore2 = new MemoryStorage();
    expect(
      saveRunState(vaultAwardNext, vaultStore2, undefined, { content: twoRelicPack }),
    ).toEqual({ ok: true });
    expect(loadRunSave(vaultStore2, { content: twoRelicPack }).status).toBe('ok');

    // 2a-3. Shrine (direct blessing + shrineChoiceMode + acquireExploreRelic): trims/dedups & never re-awards
    const shrineBase = createRun(71203, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: false,
    });
    const shrine = shrineBase.dungeon.shrines[0]!;
    const shrineMove = findAdjacentMoveToTarget(shrineBase.dungeon, shrine.pos);
    const shrineDirtyState: RunState = {
      ...shrineBase,
      relics: makeDirtyRelics('relic_lantern'),
      dungeon: {
        ...shrineBase.dungeon,
        playerPos: shrineMove.from,
        encounters: shrineBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        shrines: shrineBase.dungeon.shrines.map((s) =>
          s.id === shrine.id ? { ...s, claimed: false } : { ...s, claimed: true },
        ),
      },
    };
    const shrineNoDupNext = step(
      shrineDirtyState,
      { type: 'move', dir: shrineMove.dir },
      singleLanternPack,
    );
    assertUniqueTrimmedRelics(shrineNoDupNext.relics);
    expect(shrineNoDupNext.relics.map((r) => r.id)).toEqual(['relic_lantern']);
    const shrineStore1 = new MemoryStorage();
    expect(
      saveRunState(shrineNoDupNext, shrineStore1, undefined, { content: singleLanternPack }),
    ).toEqual({ ok: true });
    expect(loadRunSave(shrineStore1, { content: singleLanternPack }).status).toBe('ok');

    const shrineAwardNext = step(
      shrineDirtyState,
      { type: 'move', dir: shrineMove.dir },
      twoRelicPack,
    );
    assertUniqueTrimmedRelics(shrineAwardNext.relics);
    expect(shrineAwardNext.relics.map((r) => r.id)).toEqual([
      'relic_lantern',
      'relic_fracture_mirror',
    ]);
    const shrineStore2 = new MemoryStorage();
    expect(
      saveRunState(shrineAwardNext, shrineStore2, undefined, { content: twoRelicPack }),
    ).toEqual({ ok: true });
    expect(loadRunSave(shrineStore2, { content: twoRelicPack }).status).toBe('ok');

    // Shrine choice mode + acquireExploreRelic when dirty state already holds ' relic_lantern '
    const shrineChoiceBase = createRun(71204, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const scShrine = shrineChoiceBase.dungeon.shrines[0]!;
    const scMove = findAdjacentMoveToTarget(shrineChoiceBase.dungeon, scShrine.pos);
    const shrineChoiceOfferNext = step(
      {
        ...shrineChoiceBase,
        shrineChoiceMode: true,
        relics: makeDirtyRelics('relic_lantern'),
        dungeon: {
          ...shrineChoiceBase.dungeon,
          playerPos: scMove.from,
          encounters: shrineChoiceBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: shrineChoiceBase.dungeon.shrines.map((s) =>
            s.id === scShrine.id ? { ...s, claimed: false } : { ...s, claimed: true },
          ),
        },
      },
      { type: 'move', dir: scMove.dir },
      twoRelicPack,
    );
    assertUniqueTrimmedRelics(shrineChoiceOfferNext.relics);
    expect(shrineChoiceOfferNext.relics.map((r) => r.id)).toEqual(['relic_lantern']);
    expect(shrineChoiceOfferNext.pendingShrineOffer?.relicIds).toEqual(['relic_fracture_mirror']);

    // Direct acquireExploreRelic guard when choose_reward targets already-held untrimmed relic
    const acquireAlreadyHeldNext = step(
      {
        ...shrineChoiceOfferNext,
        relics: makeDirtyRelics('relic_lantern'),
        pendingShrineOffer: {
          shrineId: scShrine.id,
          relicIds: ['relic_lantern'],
        },
      },
      { type: 'choose_reward', optionIndex: 0 },
      twoRelicPack,
    );
    assertUniqueTrimmedRelics(acquireAlreadyHeldNext.relics);
    expect(acquireAlreadyHeldNext.relics.map((r) => r.id)).toEqual(['relic_lantern']);
    const acquireStore = new MemoryStorage();
    expect(
      saveRunState(acquireAlreadyHeldNext, acquireStore, undefined, { content: twoRelicPack }),
    ).toEqual({ ok: true });
    expect(loadRunSave(acquireStore, { content: twoRelicPack }).status).toBe('ok');
  });

  it('[#2b][P1] does not throw TypeError when content.relics contains sparse holes, null, or non-string id across Boss victory, Vault, and Shrine', () => {
    const validRareRelic = CONTENT_PACK.relics.find((r) => r.id === 'relic_fracture_mirror')!;
    const malformedRelics = new Array<RelicDef>(4);
    malformedRelics[0] = null as unknown as RelicDef;
    // index 1 intentionally left as sparse hole
    malformedRelics[2] = { id: 123, rarity: 'rare' } as unknown as RelicDef;
    malformedRelics[3] = validRareRelic;
    const malformedPack: ContentPack = {
      ...CONTENT_PACK,
      relics: malformedRelics,
    };

    // 1. Boss victory reward
    const bossRun = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_stele']);
    const bossEvents: SimEvent[] = [];
    let bossRes: ReturnType<typeof resolveBossVictoryRewards> | undefined;
    expect(() => {
      bossRes = resolveBossVictoryRewards({
        bossState: bossRun.battle!.bossState!,
        party: bossRun.party,
        relics: [],
        rngState: bossRun.rngState,
        floor: 3,
        maxFloors: 5,
        floorHostility: bossRun.floorHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: bossEvents,
        content: malformedPack,
        dungeon: bossRun.dungeon,
        floorThemeMode: false,
        battleRewardMode: false,
      });
    }).not.toThrow();
    expect(bossRes?.relics.map((r) => r.id)).toEqual(['relic_fracture_mirror']);

    // 2. Vault (plunder & skim)
    const vaultBase = createRun(71301, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      vaultMode: true,
    });
    const vPos = vaultBase.dungeon.playerPos;
    const vaultNode: VaultNode = {
      id: 'vault_r71_malformed_pool',
      pos: vPos,
      opened: false,
      alertRadius: 4,
    };
    const vaultReady: RunState = {
      ...vaultBase,
      vaultMode: true,
      pendingVaultId: vaultNode.id,
      relics: [],
      dungeon: {
        ...vaultBase.dungeon,
        encounters: vaultBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        vaults: [vaultNode],
      },
    };
    let vaultPlunderRes: RunState | undefined;
    let vaultSkimRes: RunState | undefined;
    expect(() => {
      vaultPlunderRes = step(vaultReady, { type: 'choose_vault', choice: 'plunder' }, malformedPack);
      vaultSkimRes = step(vaultReady, { type: 'choose_vault', choice: 'skim' }, malformedPack);
    }).not.toThrow();
    expect(vaultPlunderRes?.relics.map((r) => r.id)).toEqual(['relic_fracture_mirror']);
    // Vault skim never awards 'rare' relics (falls back cleanly without throwing on sparse/malformed pool)
    expect(vaultSkimRes?.relics.map((r) => r.id)).toEqual([]);
    const validCommonRelic = CONTENT_PACK.relics.find((r) => r.rarity === 'common')!;
    const malformedSkimPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...malformedRelics, validCommonRelic],
    };
    let vaultSkimCommonRes: RunState | undefined;
    expect(() => {
      vaultSkimCommonRes = step(vaultReady, { type: 'choose_vault', choice: 'skim' }, malformedSkimPack);
    }).not.toThrow();
    expect(vaultSkimCommonRes?.relics.map((r) => r.id)).toEqual([validCommonRelic.id]);

    // 3. Shrine (direct blessing & shrineChoiceMode)
    const shrineBase = createRun(71302, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: false,
    });
    const shrine = shrineBase.dungeon.shrines[0]!;
    const shrineReady: RunState = {
      ...shrineBase,
      relics: [],
      dungeon: {
        ...shrineBase.dungeon,
        playerPos: shrine.pos,
        encounters: shrineBase.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        shrines: shrineBase.dungeon.shrines.map((s) =>
          s.id === shrine.id ? { ...s, claimed: false } : { ...s, claimed: true },
        ),
      },
    };
    let shrineDirectRes: RunState | undefined;
    let shrineChoiceRes: RunState | undefined;
    expect(() => {
      shrineDirectRes = step(shrineReady, { type: 'interact' }, malformedPack);
      shrineChoiceRes = step(
        { ...shrineReady, shrineChoiceMode: true },
        { type: 'interact' },
        malformedPack,
      );
    }).not.toThrow();
    expect(shrineDirectRes?.relics.map((r) => r.id)).toEqual(['relic_fracture_mirror']);
    expect(shrineChoiceRes?.pendingShrineOffer?.relicIds).toEqual(['relic_fracture_mirror']);
  });
});

// =============================================================================
// [R71-#3][P1] Sparse / null / non-string-id custom ContentPack safety
//   in src/sim/battle/relics.ts and src/save/storage.ts
// =============================================================================

describe('[R71-#3][P1] malformed sparse/null/non-string-id ContentPack safety in relics.ts and storage.ts', () => {
  function withMalformedPrefix<T>(validItems: readonly T[]): readonly T[] {
    const arr = new Array<T>(3 + validItems.length);
    arr[0] = null as unknown as T;
    // index 1 intentionally left as sparse hole
    arr[2] = { id: 123 } as unknown as T;
    for (let i = 0; i < validItems.length; i += 1) {
      arr[3 + i] = validItems[i]!;
    }
    return arr;
  }

  function makeOnlyMalformedArray<T>(): readonly T[] {
    const arr = new Array<T>(3);
    arr[0] = null as unknown as T;
    // index 1 intentionally left as sparse hole
    arr[2] = { id: 123 } as unknown as T;
    return arr;
  }

  it('[#3a][P1] relics.ts 4 core exported functions tolerate sparse/null/non-string-id relics & affixes and non-array effects without throwing TypeError', () => {
    const validOffenseRelic: RelicDef = {
      id: 'relic_r71_bug3_offense',
      name: 'Audit Blade',
      description: '+15% damage on hit.',
      category: 'combat',
      rarity: 'common',
      synergyTags: ['burst'],
      upsideSummary: '+15% damage',
      downsideSummary: 'none',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'add_damage_bp', value: 1500 },
        },
      ],
    };
    const validMaxHpRelic: RelicDef = {
      id: 'relic_r71_bug3_maxhp',
      name: 'Audit Vessel',
      description: '+20% max HP.',
      category: 'combat',
      rarity: 'uncommon',
      synergyTags: ['sustain'],
      upsideSummary: '+20% max HP',
      downsideSummary: 'none',
      effects: [
        {
          hook: 'on_floor_enter',
          op: { op: 'modify_max_hp_bp', value: 2000 },
        },
      ],
    };
    const brokenEffectsRelic: RelicDef = {
      id: 'relic_r71_bug3_bad_effects',
      name: 'Broken Effects Relic',
      description: 'Malformed non-array effects.',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: 'none',
      downsideSummary: 'none',
      effects: null as unknown as RelicDef['effects'],
    };
    const validBondAndOnHitAffix: AffixDef = {
      id: 'affix_r71_bug3_combo',
      name: 'Audit Combo',
      description: '+5% pact and +1 corrode on hit.',
      rarity: 'common',
      statMod: { pactBonusBp: 500 },
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
        },
      ],
    };

    const malformedPack: ContentPack = {
      ...CONTENT_PACK,
      relics: withMalformedPrefix([validOffenseRelic, validMaxHpRelic, brokenEffectsRelic]),
      affixes: withMalformedPrefix([validBondAndOnHitAffix]),
    };

    const nonArrayPack: ContentPack = {
      ...CONTENT_PACK,
      relics: null as unknown as ContentPack['relics'],
      affixes: null as unknown as ContentPack['affixes'],
    };

    const run = createRun(71310, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const baseMember = run.party.members[0]!;
    const partyWithAffix = {
      ...run.party,
      members: [{ ...baseMember, maxHp: 100, hp: 100, affixes: [validBondAndOnHitAffix.id] }],
    };
    const activeRelics: readonly RelicInstance[] = [
      { id: validOffenseRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: validMaxHpRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: brokenEffectsRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];

    // 1. computeRelicCombatProfile
    let profile: ReturnType<typeof computeRelicCombatProfile> | undefined;
    expect(() => {
      profile = computeRelicCombatProfile(activeRelics, partyWithAffix, malformedPack, true);
    }).not.toThrow();
    expect(profile?.hasActiveEffects).toBe(true);
    expect(profile?.offenseBp).toBe(11500);
    expect(profile?.pactBonusBp).toBe(500);
    expect(() => computeRelicCombatProfile(activeRelics, partyWithAffix, nonArrayPack, true)).not.toThrow();

    // 2. resolveAttackerRelicModifiers
    let attackerMods: ReturnType<typeof resolveAttackerRelicModifiers> | undefined;
    expect(() => {
      attackerMods = resolveAttackerRelicModifiers(
        activeRelics,
        partyWithAffix.members[0],
        'fire',
        malformedPack,
        undefined,
        true,
      );
    }).not.toThrow();
    expect(attackerMods?.offenseBp).toBe(11500);
    expect(attackerMods?.onHitStatusOps).toHaveLength(1);
    expect(attackerMods?.onHitStatusOps[0]?.statusId).toBe('corrode');
    expect(() =>
      resolveAttackerRelicModifiers(activeRelics, partyWithAffix.members[0], 'fire', nonArrayPack),
    ).not.toThrow();

    // 3. applyRelicPickupMaxHpMod
    let boostedParty: ReturnType<typeof applyRelicPickupMaxHpMod> | undefined;
    expect(() => {
      boostedParty = applyRelicPickupMaxHpMod(partyWithAffix, validMaxHpRelic.id, malformedPack);
    }).not.toThrow();
    expect(boostedParty?.members[0]?.maxHp).toBe(120);
    expect(() =>
      applyRelicPickupMaxHpMod(partyWithAffix, brokenEffectsRelic.id, malformedPack),
    ).not.toThrow();
    expect(() =>
      applyRelicPickupMaxHpMod(partyWithAffix, validMaxHpRelic.id, nonArrayPack),
    ).not.toThrow();

    // 4. applyActiveRelicMaxHpMods
    let scaledMaxHp: number | undefined;
    expect(() => {
      scaledMaxHp = applyActiveRelicMaxHpMods(100, activeRelics, malformedPack);
    }).not.toThrow();
    expect(scaledMaxHp).toBe(120);
    expect(applyActiveRelicMaxHpMods(100, activeRelics, nonArrayPack)).toBe(100);
  });

  it('[#3b][P1] relics.ts affix & battle-start exports (collectCreatureAffixOnHitOps, rollDeterministicAffixes, applyBattleStartRelicAndAffixHooks, computeFleeHostilityDelta) tolerate malformed ContentPack', () => {
    const shieldAndHitAffix: AffixDef = {
      id: 'affix_r71_bug3_shield_hit',
      name: 'Audit Ward',
      description: '+6 battle-start shield and +1 burn on hit.',
      rarity: 'rare',
      effects: [
        {
          hook: 'on_battle_start',
          op: { op: 'add_shield', amount: 6, target: 'self' },
        },
        {
          hook: 'on_hit',
          op: { op: 'apply_status', statusId: 'burn', stacks: 1, duration: 2, target: 'enemy' },
        },
      ],
    };
    const evadeRelic: RelicDef = {
      id: 'relic_r71_bug3_evade',
      name: 'Audit Veil',
      description: '-20% flee hostility.',
      category: 'dungeon',
      rarity: 'common',
      synergyTags: ['bond'],
      upsideSummary: '-20% flee hostility',
      downsideSummary: 'none',
      effects: [
        {
          hook: 'on_floor_enter',
          op: { op: 'modify_evade_cost_bp', value: -2000 },
        },
      ],
    };
    const malformedPack: ContentPack = {
      ...CONTENT_PACK,
      relics: withMalformedPrefix([evadeRelic]),
      affixes: withMalformedPrefix([shieldAndHitAffix]),
    };
    const nonArrayPack: ContentPack = {
      ...CONTENT_PACK,
      relics: null as unknown as ContentPack['relics'],
      affixes: null as unknown as ContentPack['affixes'],
    };

    const battleRun = enterFirstNormalBattle(71311);
    const partyWithAffix = {
      ...battleRun.party,
      members: battleRun.party.members.map((m, idx) =>
        idx === 0 ? { ...m, shield: 0, affixes: [shieldAndHitAffix.id] } : m,
      ),
    };
    const activeRelics: readonly RelicInstance[] = [
      { id: evadeRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];

    // collectCreatureAffixOnHitOps
    let ops: ReturnType<typeof collectCreatureAffixOnHitOps> | undefined;
    expect(() => {
      ops = collectCreatureAffixOnHitOps(partyWithAffix.members[0]!, malformedPack);
    }).not.toThrow();
    expect(ops).toHaveLength(1);
    expect(ops?.[0]?.statusId).toBe('burn');
    expect(collectCreatureAffixOnHitOps(partyWithAffix.members[0]!, nonArrayPack)).toEqual([]);

    // rollDeterministicAffixes
    let rolled: readonly string[] | undefined;
    expect(() => {
      rolled = rollDeterministicAffixes(malformedPack, () => 9999);
    }).not.toThrow();
    expect(rolled).toEqual([shieldAndHitAffix.id]);
    expect(rollDeterministicAffixes(nonArrayPack, () => 9999)).toEqual([]);

    // applyBattleStartRelicAndAffixHooks
    const events: SimEvent[] = [];
    let battleStartRes: ReturnType<typeof applyBattleStartRelicAndAffixHooks> | undefined;
    expect(() => {
      battleStartRes = applyBattleStartRelicAndAffixHooks({
        party: partyWithAffix,
        enemies: battleRun.battle!.enemies,
        relics: activeRelics,
        events,
        content: malformedPack,
      });
    }).not.toThrow();
    expect(battleStartRes?.party.members[0]?.shield).toBe(6);
    expect(() =>
      applyBattleStartRelicAndAffixHooks({
        party: partyWithAffix,
        enemies: battleRun.battle!.enemies,
        relics: activeRelics,
        events: [],
        content: nonArrayPack,
      }),
    ).not.toThrow();

    // computeFleeHostilityDelta
    expect(computeFleeHostilityDelta(10, activeRelics, malformedPack)).toBe(8);
    expect(computeFleeHostilityDelta(10, activeRelics, nonArrayPack)).toBe(10);
  });

  it('[#3c][P1] storage.ts saveMetaProgress and loadMetaSave survive malformed sparse/null/non-string-id options.content and preserve valid entries', () => {
    const validSpecies = CONTENT_PACK.species.find((s) => s.id === 'echo_eave')!;
    const validAffix = CONTENT_PACK.affixes[0]!;
    const validRelic = CONTENT_PACK.relics[0]!;

    const malformedMetaPack: ContentPack = {
      ...CONTENT_PACK,
      species: withMalformedPrefix(CONTENT_PACK.species),
      skills: withMalformedPrefix(CONTENT_PACK.skills),
      relics: withMalformedPrefix(CONTENT_PACK.relics),
      affixes: withMalformedPrefix(CONTENT_PACK.affixes),
      ...(CONTENT_PACK.difficulties !== undefined
        ? { difficulties: withMalformedPrefix(CONTENT_PACK.difficulties) }
        : {}),
      ...(CONTENT_PACK.unlockRules !== undefined
        ? { unlockRules: withMalformedPrefix(CONTENT_PACK.unlockRules) }
        : {}),
    };

    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const metaToSave: MetaProgress = {
      ...baseMeta,
      unlockedRelicIds: [validRelic.id],
      bestFloor: 2,
      runsCompleted: 1,
      runsAttempted: 1,
      codex: {
        ...baseMeta.codex,
        pactedSpeciesCount: 1,
        entries: {
          [validSpecies.id]: {
            speciesId: validSpecies.id,
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [validAffix.id],
          },
        },
      },
    };

    // 1. Pre-written valid meta save loaded via malformed options.content fails closed without throwing
    const prewrittenStore = new MemoryStorage();
    expect(saveMetaProgress(metaToSave, prewrittenStore, () => 1796101200000)).toEqual({ ok: true });
    let loadedPrewritten: ReturnType<typeof loadMetaSave> | undefined;
    expect(() => {
      loadedPrewritten = loadMetaSave(prewrittenStore, { content: malformedMetaPack });
    }).not.toThrow();
    expect(loadedPrewritten?.status).toBe('corrupted');

    // 2. saveMetaProgress + loadMetaSave with malformed options.content fail closed without throwing
    const roundTripStore = new MemoryStorage();
    let saveRes: ReturnType<typeof saveMetaProgress> | undefined;
    expect(() => {
      saveRes = saveMetaProgress(metaToSave, roundTripStore, () => 1796101200000, {
        content: malformedMetaPack,
      });
    }).not.toThrow();
    expect(saveRes?.ok).toBe(false);

    let loadedRoundTrip: ReturnType<typeof loadMetaSave> | undefined;
    expect(() => {
      loadedRoundTrip = loadMetaSave(roundTripStore, { content: malformedMetaPack });
    }).not.toThrow();
    expect(loadedRoundTrip?.status).toBe('empty');

    // 3. All-garbage pack (zero valid items) never throws TypeError
    const garbageMetaPack: ContentPack = {
      ...CONTENT_PACK,
      species: makeOnlyMalformedArray(),
      affixes: makeOnlyMalformedArray(),
      relics: makeOnlyMalformedArray(),
      skills: makeOnlyMalformedArray(),
    };
    const garbageStore = new MemoryStorage();
    expect(() =>
      saveMetaProgress(metaToSave, garbageStore, () => 1796101200000, { content: garbageMetaPack }),
    ).not.toThrow();
    expect(() => loadMetaSave(prewrittenStore, { content: garbageMetaPack })).not.toThrow();
  });

  it('[#3d][P1] storage.ts isValidRunStateShape, saveRunState, and loadRunSave survive malformed sparse/null/non-string-id options.content', () => {
    const malformedRunPack: ContentPack = {
      ...CONTENT_PACK,
      species: withMalformedPrefix(CONTENT_PACK.species),
      skills: withMalformedPrefix(CONTENT_PACK.skills),
      relics: withMalformedPrefix(CONTENT_PACK.relics),
      affixes: withMalformedPrefix(CONTENT_PACK.affixes),
      encounters: withMalformedPrefix(CONTENT_PACK.encounters),
      ...(CONTENT_PACK.difficulties !== undefined
        ? { difficulties: withMalformedPrefix(CONTENT_PACK.difficulties) }
        : {}),
      ...(CONTENT_PACK.unlockRules !== undefined
        ? { unlockRules: withMalformedPrefix(CONTENT_PACK.unlockRules) }
        : {}),
    };
    const malformedSkillsAffixesOnlyPack: ContentPack = {
      ...CONTENT_PACK,
      skills: withMalformedPrefix(CONTENT_PACK.skills),
      affixes: withMalformedPrefix(CONTENT_PACK.affixes),
    };
    const garbageRunPack: ContentPack = {
      ...CONTENT_PACK,
      species: makeOnlyMalformedArray(),
      skills: makeOnlyMalformedArray(),
      relics: makeOnlyMalformedArray(),
      affixes: makeOnlyMalformedArray(),
      encounters: makeOnlyMalformedArray(),
    };

    const run = createRun(71312, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const validRelicId = CONTENT_PACK.relics[0]!.id;
    const baseline: RunPreRunBaseline = {
      bestFloor: 1,
      unlockedRelicIds: [validRelicId],
      unboundStarterIds: ['echo_eave'],
    };

    // 1. Pre-written valid run save loaded via malformedRunPack fails closed without throwing
    const prewrittenStore = new MemoryStorage();
    expect(
      saveRunState(run, prewrittenStore, () => 1796101200000, { preRunBaseline: baseline }),
    ).toEqual({ ok: true });
    let loadedFullMalformed: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      loadedFullMalformed = loadRunSave(prewrittenStore, { content: malformedRunPack });
    }).not.toThrow();
    expect(loadedFullMalformed?.status).toBe('corrupted');

    // 2. Pre-written valid run save loaded via malformedSkillsAffixesOnlyPack fails closed without throwing
    const prewrittenStore2 = new MemoryStorage();
    expect(
      saveRunState(run, prewrittenStore2, () => 1796101200000, { preRunBaseline: baseline }),
    ).toEqual({ ok: true });
    let loadedSkillsMalformed: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      loadedSkillsMalformed = loadRunSave(prewrittenStore2, {
        content: malformedSkillsAffixesOnlyPack,
      });
    }).not.toThrow();
    expect(loadedSkillsMalformed?.status).toBe('corrupted');

    // 3. saveRunState + loadRunSave with malformedRunPack fail closed cleanly without throwing
    const roundTripStore = new MemoryStorage();
    let saveRunRes: ReturnType<typeof saveRunState> | undefined;
    expect(() => {
      saveRunRes = saveRunState(run, roundTripStore, () => 1796101200000, {
        content: malformedRunPack,
        preRunBaseline: baseline,
      });
    }).not.toThrow();
    expect(saveRunRes).toEqual({ ok: false, reason: 'invalid_run_fields' });

    let loadRoundTripRes: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      loadRoundTripRes = loadRunSave(roundTripStore, { content: malformedRunPack });
    }).not.toThrow();
    expect(loadRoundTripRes?.status).toBe('empty');

    // 4. All-garbage pack returns structured rejection without throwing TypeError
    const garbageStore = new MemoryStorage();
    let garbageSaveRes: ReturnType<typeof saveRunState> | undefined;
    expect(() => {
      garbageSaveRes = saveRunState(run, garbageStore, () => 1796101200000, {
        content: garbageRunPack,
      });
    }).not.toThrow();
    expect(garbageSaveRes).toEqual({ ok: false, reason: 'invalid_run_fields' });

    const prewrittenForGarbage = new MemoryStorage();
    expect(saveRunState(run, prewrittenForGarbage, () => 1796101200000)).toEqual({ ok: true });
    let garbageLoadRes: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      garbageLoadRes = loadRunSave(prewrittenForGarbage, { content: garbageRunPack });
    }).not.toThrow();
    expect(garbageLoadRes).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  it('[Audit b99e49dd P1-3] trims padded relic ids in sanitizeRelicContentPack for maxHp/vision mods, filters unsafe keys in compactRelicList, and deduplicates Boss trophy candidates by (id asc, rarity desc) order-independently', () => {
    const paddedBossHpVisionRelic: RelicDef = {
      id: '  boss_hp_vision  ',
      name: 'Audit Vision Vessel',
      description: '+20% max HP and +2 vision radius.',
      category: 'dungeon',
      rarity: 'rare',
      synergyTags: ['sustain'],
      upsideSummary: '+20% max HP, +2 vision',
      downsideSummary: 'none',
      dungeonMod: { visionRadiusDelta: 2 },
      effects: [
        {
          hook: 'on_floor_enter',
          op: { op: 'modify_max_hp_bp', value: 2000 },
        },
      ],
    };
    const unsafeProtoRelic: RelicDef = {
      ...paddedBossHpVisionRelic,
      id: '__proto__',
      name: 'Unsafe Proto',
    };
    const unsafeConstructorRelic: RelicDef = {
      ...paddedBossHpVisionRelic,
      id: ' constructor ',
      name: 'Unsafe Constructor',
    };
    const blankRelic: RelicDef = {
      ...paddedBossHpVisionRelic,
      id: '   ',
      name: 'Blank',
    };
    const paddedPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [unsafeProtoRelic, unsafeConstructorRelic, blankRelic, paddedBossHpVisionRelic],
    };
    const dirtyHeldRelics: readonly RelicInstance[] = [
      { id: '__proto__', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: ' constructor ', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'prototype', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: '   ', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];

    // 1. resolveBossVictoryRewards: padded '  boss_hp_vision  ' awards 'boss_hp_vision',
    //    applies +2000bp maxHp AND +2 visionRadiusDelta, and strips unsafe keys from held relics
    const bossRun = enterF5Boss(71401, 'corrode_fume', ['echo_well']);
    const normalizedParty = {
      ...bossRun.party,
      members: bossRun.party.members.map((m) => ({ ...m, maxHp: 100, hp: 100 })),
    };
    const baseDungeon = { ...bossRun.dungeon, visionRadius: 7 };
    const bossEvents: SimEvent[] = [];
    const bossRes = resolveBossVictoryRewards({
      bossState: bossRun.battle!.bossState!,
      party: normalizedParty,
      relics: dirtyHeldRelics,
      rngState: bossRun.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: bossRun.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: bossEvents,
      content: paddedPack,
      dungeon: baseDungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    expect(bossRes.relics.map((r) => r.id)).toEqual(['boss_hp_vision']);
    expect(bossRes.party.members[0]?.maxHp).toBe(120);
    expect(bossRes.dungeon.visionRadius).toBe(9);

    // 2. resolveEliteTrialVictoryRewards: padded '  boss_hp_vision  ' applies +2000bp maxHp
    //    AND +2 visionRadiusDelta, and strips unsafe keys from held relics
    const trialRun = createRun(71402, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const trialParty = {
      ...trialRun.party,
      members: trialRun.party.members.map((m) => ({ ...m, maxHp: 100, hp: 100 })),
    };
    const trialDungeon = { ...trialRun.dungeon, visionRadius: 7 };
    const trialEvents: SimEvent[] = [];
    const trialRes = resolveEliteTrialVictoryRewards({
      battle: {
        eliteTrialId: 'trial_b99_p13',
        eliteTrialKind: 'iron_gauntlet',
        eliteTrialRewardKind: 'rare_relic',
      },
      seed: 71402,
      floor: 2,
      floorHostility: trialRun.floorHostility,
      dungeon: trialDungeon,
      party: trialParty,
      relics: dirtyHeldRelics,
      events: trialEvents,
      content: paddedPack,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    expect(trialRes.relics.map((r) => r.id)).toEqual(['boss_hp_vision']);
    expect(trialRes.party.members[0]?.maxHp).toBe(120);
    expect(trialRes.dungeon.visionRadius).toBe(9);

    // 3. selectBossTrophyRelicCandidates duplicate-ID order independence:
    //    [common('dup'), rare('dup')] vs [rare('dup'), common('dup')] produce identical results
    const commonDup: RelicDef = {
      ...paddedBossHpVisionRelic,
      id: 'dup',
      name: 'Dup Common',
      rarity: 'common',
      dungeonMod: undefined,
      effects: [],
    };
    const rareDup: RelicDef = {
      ...paddedBossHpVisionRelic,
      id: 'dup',
      name: 'Dup Rare',
      rarity: 'rare',
      dungeonMod: undefined,
      effects: [],
    };
    const commonFirstEvents: SimEvent[] = [];
    const commonFirstRes = resolveBossVictoryRewards({
      bossState: bossRun.battle!.bossState!,
      party: normalizedParty,
      relics: [],
      rngState: bossRun.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: bossRun.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: commonFirstEvents,
      content: { ...CONTENT_PACK, relics: [commonDup, rareDup] },
      dungeon: baseDungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    const rareFirstEvents: SimEvent[] = [];
    const rareFirstRes = resolveBossVictoryRewards({
      bossState: bossRun.battle!.bossState!,
      party: normalizedParty,
      relics: [],
      rngState: bossRun.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: bossRun.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: rareFirstEvents,
      content: { ...CONTENT_PACK, relics: [rareDup, commonDup] },
      dungeon: baseDungeon,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    expect(commonFirstRes.relics.map((r) => r.id)).toEqual(['dup']);
    expect(rareFirstRes.relics.map((r) => r.id)).toEqual(['dup']);
    expect(commonFirstEvents).toEqual(rareFirstEvents);
  });

  it('[Audit 3ac64cc7][P1-3] tolerates sparse/null/non-object skill effects across combat.ts enemy intent scoring, stack-cost detonate checks, and boss weakness interrupt checks', () => {
    // 1. buildEnemyIntents (combat.ts:553, 657, 1484, 1490): enemy skill with sparse/null/non-object effects
    const sparseEnemyEffects = new Array<SimSkillEffect>(4);
    sparseEnemyEffects[1] = null as unknown as SimSkillEffect;
    sparseEnemyEffects[2] = 'bad_eff' as unknown as SimSkillEffect;
    sparseEnemyEffects[3] = { kind: 'damage', power: 30 };

    const sparseEnemySkill: SkillDef = {
      id: 'audit_3ac_sparse_enemy_strike',
      name: 'Sparse Enemy Strike',
      description: 'Sparse enemy strike test skill.',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 30,
      cost: { type: 'none', amount: 0 },
      effects: sparseEnemyEffects,
    };

    const sparseActiveEffects = new Array<SimSkillEffect>(5);
    sparseActiveEffects[1] = null as unknown as SimSkillEffect;
    sparseActiveEffects[2] = 99 as unknown as SimSkillEffect;
    sparseActiveEffects[3] = {
      kind: 'apply_status',
      target: 'target',
      statusId: STATUS_WEAKNESS,
      stacks: 2,
    };
    sparseActiveEffects[4] = {
      kind: 'detonate_status',
      from: 'target',
      statusId: STATUS_CORRODE,
      powerPerStack: 20,
      consumeAll: true,
    };
    const sparseActivePlayerSkill: SkillDef = {
      id: 'audit_3ac_sparse_player_detonate',
      name: 'Sparse Player Detonate',
      description: 'Sparse player detonate test skill.',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      cost: { type: 'stacks', from: 'target', statusId: STATUS_CORRODE, amount: 1 },
      effects: sparseActiveEffects,
    };

    const sparseBreakPassiveEffects = new Array<SimSkillEffect>(3);
    sparseBreakPassiveEffects[1] = null as unknown as SimSkillEffect;
    sparseBreakPassiveEffects[2] = {
      kind: 'apply_status',
      target: 'target',
      statusId: STATUS_WEAKNESS,
      stacks: 2,
    };
    const sparseBreakPassive: SkillDef = {
      id: 'audit_3ac_sparse_break_passive',
      name: 'Sparse Break Passive',
      description: 'Sparse break passive test skill.',
      element: 'metal',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: sparseBreakPassiveEffects,
    };

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        sparseEnemySkill,
        sparseActivePlayerSkill,
        sparseBreakPassive,
      ],
    };

    const battleRun = enterFirstNormalBattle(73101);
    const enemyWithSparseSkill = {
      ...battleRun.battle!.enemies[0]!,
      skillIds: [sparseEnemySkill.id],
    };
    const activePlayer = battleRun.party.members[battleRun.party.activeIndex]!;
    const intents = buildEnemyIntents(
      [enemyWithSparseSkill],
      activePlayer,
      1,
      customPack,
      {},
      1,
      battleRun.party.members,
      0,
    );
    expect(intents).toHaveLength(1);
    expect(intents[0]!.skillId).toBe(sparseEnemySkill.id);
    expect(intents[0]!.estimatedDamage).toBeGreaterThan(0);

    // 2. handleUseSkill against charging F5 boss (exercises combat.ts:352 stacksConsumedByDetonate,
    //    combat.ts:4721 on_break passive weakness check, combat.ts:4757 active weakness check)
    const bossRun = enterF5Boss(73102, 'corrode_fume', ['echo_well']);
    const boss0 = bossRun.battle!.enemies[0]!;
    const corrodedChargingBoss = addStatusStacks(
      { ...boss0, shield: 1, spd: 1 },
      STATUS_CORRODE,
      2,
    ).updatedUnit;
    const preparedPlayer = {
      ...bossRun.party.members[0]!,
      spd: 99,
      atk: 30,
      skillIds: [sparseActivePlayerSkill.id, sparseBreakPassive.id],
    };
    const chargingBossState = {
      ...bossRun.battle!.bossState!,
      charge: {
        ultimateId: 'fume_blight',
        element: 'water' as const,
        targetRow: 'all' as const,
        basePower: 150,
        pierceShield: false,
        remainingTurns: 2,
        totalTurns: 2,
        interruptKinds: ['min_weakness' as const],
        interruptMinWeakness: 2,
        backlashDamageBp: 1000,
        backlashWeakness: 1,
        backlashVulnerable: 1,
      },
    };
    const bossReadyState: RunState = {
      ...bossRun,
      party: { ...bossRun.party, members: [preparedPlayer] },
      battle: {
        ...bossRun.battle!,
        enemies: [corrodedChargingBoss],
        bossState: chargingBossState,
      },
    };
    const afterSkill = handleUseSkill(
      bossReadyState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      bossReadyState.tick + 1,
      customPack,
    );
    expect(
      afterSkill.lastEvents.some((e) => e.type === 'boss_charge_interrupted'),
    ).toBe(true);
  });

  it('[Audit 3ac64cc7][P2-6] sanitizes floorHostility in resolveBossVictoryRewards & resolveEliteTrialVictoryRewards and guards non-object/Array relics in selectEliteTrialRareRelicId', () => {
    const bossRun = enterF5Boss(73201, 'corrode_fume', ['echo_well']);
    const party = bossRun.party;
    const dungeon = bossRun.dungeon;

    // 1. resolveBossVictoryRewards with NaN / +Infinity / negative / over-cap floorHostility
    const bossCases: ReadonlyArray<{
      readonly floor: number;
      readonly inputHostility: number;
      readonly expectedHostility: number;
    }> = [
      { floor: 3, inputHostility: Number.NaN, expectedHostility: 0 },
      { floor: 3, inputHostility: Number.POSITIVE_INFINITY, expectedHostility: 0 },
      { floor: 3, inputHostility: -25, expectedHostility: 0 },
      { floor: 3, inputHostility: 2_500_000, expectedHostility: 1_000_000 - 10 },
      { floor: 5, inputHostility: Number.NaN, expectedHostility: 0 },
      { floor: 5, inputHostility: -25, expectedHostility: 0 },
      { floor: 5, inputHostility: 2_500_000, expectedHostility: 1_000_000 },
    ];
    for (const tc of bossCases) {
      const res = resolveBossVictoryRewards({
        bossState: bossRun.battle!.bossState!,
        party,
        relics: [],
        rngState: bossRun.rngState,
        floor: tc.floor,
        maxFloors: 5,
        floorHostility: tc.inputHostility,
        bossPacted: false,
        standardHealAmount: 0,
        events: [],
        content: CONTENT_PACK,
        dungeon,
        floorThemeMode: false,
        battleRewardMode: true,
      });
      expect(res.floorHostility).toBe(tc.expectedHostility);
      expect(Number.isSafeInteger(res.floorHostility)).toBe(true);
    }

    // 2. resolveEliteTrialVictoryRewards with NaN / +Infinity / negative / over-cap floorHostility
    const trialRun = createRun(73202, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const bondCases: ReadonlyArray<{
      readonly inputHostility: number;
      readonly expectedHostility: number;
      readonly expectedDelta: number;
    }> = [
      { inputHostility: Number.NaN, expectedHostility: 0, expectedDelta: 0 },
      { inputHostility: Number.POSITIVE_INFINITY, expectedHostility: 0, expectedDelta: 0 },
      { inputHostility: -10, expectedHostility: 0, expectedDelta: 0 },
      { inputHostility: 2_500_000, expectedHostility: 1_000_000 - 15, expectedDelta: -15 },
      { inputHostility: 30, expectedHostility: 15, expectedDelta: -15 },
    ];
    for (const tc of bondCases) {
      const events: SimEvent[] = [];
      const res = resolveEliteTrialVictoryRewards({
        battle: {
          eliteTrialId: 'trial_3ac_bond',
          eliteTrialKind: 'iron_gauntlet',
          eliteTrialRewardKind: 'high_bond_sigil',
        },
        seed: 73202,
        floor: 2,
        floorHostility: tc.inputHostility,
        dungeon: trialRun.dungeon,
        party: trialRun.party,
        relics: [],
        events,
        content: CONTENT_PACK,
        floorThemeMode: false,
      });
      expect(res.floorHostility).toBe(tc.expectedHostility);
      const evt = events.find((e) => e.type === 'elite_trial_resolved');
      expect(evt?.type).toBe('elite_trial_resolved');
      if (evt?.type === 'elite_trial_resolved') {
        expect(evt.hostilityDelta).toBe(tc.expectedDelta);
        expect(Object.is(evt.hostilityDelta, -0)).toBe(false);
      }
    }

    // Early-return path (empty eliteTrialId) and rare_relic path also sanitize floorHostility
    const earlyRes = resolveEliteTrialVictoryRewards({
      battle: { eliteTrialId: '' },
      seed: 73202,
      floor: 2,
      floorHostility: Number.NaN,
      dungeon: trialRun.dungeon,
      party: trialRun.party,
      relics: [],
      events: [],
      content: CONTENT_PACK,
      floorThemeMode: false,
    });
    expect(earlyRes.floorHostility).toBe(0);

    // 3. rare_relic selection ignores Array/non-object entries with .id property
    const validRareRelic: RelicDef = {
      id: 'audit_3ac_valid_rare',
      name: 'Valid Rare Relic',
      description: 'Safe relic.',
      category: 'combat',
      rarity: 'rare',
      synergyTags: ['echo'],
      upsideSummary: 'none',
      downsideSummary: 'none',
      effects: [],
    };
    const arrayDisguisedRelic = Object.assign([], {
      id: 'audit_3ac_array_relic',
      rarity: 'rare',
    }) as unknown as RelicDef;
    const fnDisguisedRelic = Object.assign(() => {}, {
      id: 'audit_3ac_fn_relic',
      rarity: 'rare',
    }) as unknown as RelicDef;
    const mixedRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        null as unknown as RelicDef,
        'string_relic' as unknown as RelicDef,
        arrayDisguisedRelic,
        fnDisguisedRelic,
        validRareRelic,
      ],
    };
    const rareRes = resolveEliteTrialVictoryRewards({
      battle: {
        eliteTrialId: 'trial_3ac_rare',
        eliteTrialKind: 'iron_gauntlet',
        eliteTrialRewardKind: 'rare_relic',
      },
      seed: 73203,
      floor: 2,
      floorHostility: Number.NaN,
      dungeon: trialRun.dungeon,
      party: trialRun.party,
      relics: [],
      events: [],
      content: mixedRelicPack,
      floorThemeMode: false,
      battleRewardMode: false,
    });
    expect(rareRes.floorHostility).toBe(0);
    expect(rareRes.relics.map((r) => r.id)).toEqual(['audit_3ac_valid_rare']);
  });
});
