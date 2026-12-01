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
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  findWeaknessBenchAlly,
  resolveBattleFrontAllyIndex,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type RunState,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? (map.get(k) ?? null) : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function writeTamperedRun(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1700000000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function stepIntoEncounter(
  state: RunState,
  predicate: (enc: RunState['dungeon']['encounters'][number]) => boolean,
): RunState {
  const enc = state.dungeon.encounters.find((e) => !e.resolved && predicate(e));
  if (!enc) {
    throw new Error('Expected matching encounter on floor');
  }
  const dirs: readonly [Direction, number, number][] = [
    ['right', -1, 0],
    ['left', 1, 0],
    ['down', 0, -1],
    ['up', 0, 1],
  ];
  const { width, height, tiles } = state.dungeon;
  for (const [dir, dx, dy] of dirs) {
    const px = enc.pos.x + dx;
    const py = enc.pos.y + dy;
    if (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall'
    ) {
      const adjacent: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters: state.dungeon.encounters.map((e) =>
            e.id === enc.id ? e : { ...e, resolved: true },
          ),
        },
      };
      const entered = step(adjacent, { type: 'move', dir }, CONTENT_PACK);
      if (entered.phase === 'battle') {
        return entered;
      }
    }
  }
  throw new Error('Could not enter battle with matching encounter');
}

function descendToFloor(seed: number, targetFloor: number, opts?: { sanctuaryMode?: boolean }): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    ...(opts?.sanctuaryMode ? { sanctuaryMode: true } : {}),
  });
  for (let f = 1; f < targetFloor; f += 1) {
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
  }
  return state;
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private readonly classes = new Set<string>();

  get className(): string {
    return [...this.classes].join(' ');
  }
  set className(value: string) {
    this.classes.clear();
    for (const tok of String(value).split(/\s+/)) {
      if (tok) this.classes.add(tok);
    }
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
    },
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      return next;
    },
    contains: (token: string) => this.classes.has(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }
  get isConnected(): boolean {
    return this.parentNode !== null;
  }
  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  focus(): void {}
  blur(): void {}
  getContext(): Record<string, unknown> {
    const noop = () => {};
    return {
      save: noop,
      restore: noop,
      setTransform: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      rect: noop,
      roundRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      drawImage: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 32 }),
      setLineDash: noop,
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
    };
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 120, height: 32, right: 120, bottom: 32 };
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  findAll(pred: (el: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
}

const origPresence = {
  window: Object.prototype.hasOwnProperty.call(globalThis, 'window'),
  document: Object.prototype.hasOwnProperty.call(globalThis, 'document'),
  Element: Object.prototype.hasOwnProperty.call(globalThis, 'Element'),
  HTMLElement: Object.prototype.hasOwnProperty.call(globalThis, 'HTMLElement'),
  HTMLButtonElement: Object.prototype.hasOwnProperty.call(globalThis, 'HTMLButtonElement'),
  Node: Object.prototype.hasOwnProperty.call(globalThis, 'Node'),
};
const origValues = {
  window: (globalThis as Record<string, unknown>).window,
  document: (globalThis as Record<string, unknown>).document,
  Element: (globalThis as Record<string, unknown>).Element,
  HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
  HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
  Node: (globalThis as Record<string, unknown>).Node,
};

function installFakeDom(search = '?seed=20260418&fresh=1', storage = createMemoryStorage()) {
  const fakeDoc = {
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => new FakeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    location: { search },
    localStorage: storage,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Element = FakeEl;
  (globalThis as Record<string, unknown>).HTMLElement = FakeEl;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeEl;
  (globalThis as Record<string, unknown>).Node = FakeEl;
  return { host: new FakeEl('div'), storage };
}

afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'Element', 'HTMLElement', 'HTMLButtonElement', 'Node'] as const) {
    if (origPresence[key]) g[key] = origValues[key];
    else delete g[key];
  }
});

describe('R10 deep quality audit fixes (5 verified bugs: 4x P1 + 1x P2)', () => {
  // ---------------------------------------------------------------------------
  // [R10-P1-1] Boss-battle sidekicks do NOT inherit { kind: 'shield_broken' } from battle.isBoss
  // ---------------------------------------------------------------------------
  it('[R10-P1-1] Floor 3 boss sidekicks (0-shield corrode_thorn/seal_vermilion) are pactable without impossible shield_broken lock while boss [0] keeps shield_broken', () => {
    const floor3 = descendToFloor(1, 3);
    const bossBattle = stepIntoEncounter(floor3, (e) => e.tier === 'boss');
    expect(bossBattle.battle?.isBoss).toBe(true);
    expect(bossBattle.battle!.enemies.length).toBeGreaterThanOrEqual(2);

    // Ensure sidekick [1] is 0-shield uncommon without bondCondition (corrode_thorn)
    const sidekickTemplate = bossBattle.battle!.enemies[1]!;
    const bossEnemy = bossBattle.battle!.enemies[0]!;
    const zeroShieldSidekick: CreatureInstance = {
      ...sidekickTemplate,
      speciesId: 'corrode_thorn',
      clan: 'corrode',
      element: 'wood',
      hp: 50,
      maxHp: 50,
      shield: 0,
      weakness: 2,
    };
    const riggedBossBattle: RunState = {
      ...bossBattle,
      battle: {
        ...bossBattle.battle!,
        enemies: [{ ...bossEnemy, hp: bossEnemy.maxHp, shield: 15 }, zeroShieldSidekick],
        enemyShieldBroken: false,
        brokenEnemyUids: undefined,
      },
    };

    // 1. Attempting pact directly on sidekick [1] MUST NOT fail with pact_condition_not_met!
    const pactSidekick = step(
      riggedBossBattle,
      { type: 'attempt_pact', targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      pactSidekick.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(false);
    expect(pactSidekick.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);

    // 2. Attempting pact on unbroken boss [0] MUST still be blocked by boss shield_broken condition!
    const pactBoss = step(
      riggedBossBattle,
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      pactBoss.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(true);

    // 3. After defeating boss [0] so sidekick [1] is sole survivor, pactFactors must NOT stamp shield_broken onto sidekick!
    const bossLowHp: RunState = {
      ...riggedBossBattle,
      battle: {
        ...riggedBossBattle.battle!,
        enemies: [{ ...bossEnemy, hp: 1, shield: 0 }, zeroShieldSidekick],
        ...(riggedBossBattle.battle!.bossState !== undefined
          ? {
              bossState: {
                ...riggedBossBattle.battle!.bossState,
                phase: riggedBossBattle.battle!.bossState.maxPhases,
              },
            }
          : {}),
      },
    };
    const afterBossKo = step(
      bossLowHp,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterBossKo.phase).toBe('battle');
    expect(afterBossKo.battle!.enemies[0]!.hp).toBe(0);
    expect(afterBossKo.battle!.pactTargetUid).toBe(zeroShieldSidekick.uid);
    expect(afterBossKo.battle!.pactFactors.bondCondition).toBeNull();
    expect(afterBossKo.battle!.pactFactors.conditionMet).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // [R10-P1-2] [Tab] / selectedTargetIndex syncs liveAdapter battle.binding AND ExploreScene.requestAttemptPact()
  // ---------------------------------------------------------------------------
  it('[R10-P1-2] selectedTargetIndex=1 updates liveAdapter battle.binding to Enemy 1 and ExploreScene.requestAttemptPact() targets Enemy 1', () => {
    const base = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const battle = stepIntoEncounter(base, () => true);
    expect(battle.battle!.enemies.length).toBeGreaterThanOrEqual(2);

    // Give Enemy 0 and Enemy 1 clearly distinct species/weakness so binding telemetry differs unmistakably
    const enemy0: CreatureInstance = {
      ...battle.battle!.enemies[0]!,
      speciesId: 'corrode_rust',
      clan: 'corrode',
      element: 'metal',
      weakness: 0,
      hostility: 30,
    };
    const enemy1: CreatureInstance = {
      ...battle.battle!.enemies[1]!,
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      weakness: 3,
      hostility: 10,
    };
    const duoState: RunState = {
      ...battle,
      battle: {
        ...battle.battle!,
        enemies: [enemy0, enemy1],
        pactTargetUid: enemy0.uid,
      },
    };

    // 1. liveAdapter with selectedTargetIndex: 1 MUST project Enemy 1's binding target & higher chancePct
    const vm0 = projectRunStateToViewModel(duoState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const vm1 = projectRunStateToViewModel(duoState, { content: CONTENT_PACK, selectedTargetIndex: 1 });
    expect(vm0.battle!.binding!.targetInstanceId).toBe(enemy0.uid);
    expect(vm1.battle!.binding!.targetInstanceId).toBe(enemy1.uid);
    expect(vm1.battle!.binding!.targetSpeciesId).toBe('ember_candle');
    expect(vm1.battle!.binding!.breakdown.weaknessBonusPct).toBe(24); // 3 * 8%
    expect(vm1.battle!.binding!.chancePct).toBeGreaterThan(vm0.battle!.binding!.chancePct);

    // 2. ExploreScene with selectedTargetIndex = 1 dispatches attempt_pact targeting Enemy 1!
    const dom = installFakeDom();
    const scene = new ExploreScene({ uiContainer: dom.host as unknown as HTMLElement }) as unknown as {
      runState: RunState | null;
      currentVm: ReturnType<typeof projectRunStateToViewModel>;
      selectedTargetIndex: number;
      hasManualTargetSelection: boolean;
      readSnapshot: () => ReturnType<typeof projectRunStateToViewModel>;
      requestAttemptPact: () => void;
      dispose: () => void;
    };
    try {
      scene.runState = duoState;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.currentVm = scene.readSnapshot();
      expect(scene.currentVm.battle?.binding?.targetInstanceId).toBe(enemy1.uid);

      scene.requestAttemptPact();
      const pactEv = scene.runState?.lastEvents.find((ev) => ev.type === 'pact_attempted') as
        | { readonly type: 'pact_attempted'; readonly targetUid?: string }
        | undefined;
      expect(pactEv).toBeDefined();
      expect(pactEv?.targetUid).toBe(enemy1.uid);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // [R10-P1-3] storage.ts rejects disconnected stairs/boss, wrong stairs tile, remote/overlapping sanctuary & broken battle invariants
  // ---------------------------------------------------------------------------
  it('[R10-P1-3] rejects tampered saves with unreachable stairs/boss, non-stairs_down stairsPos, remote/overlapping sanctuary, or broken battle invariants', () => {
    const floor2 = descendToFloor(42, 2, { sanctuaryMode: true });
    const sanct = floor2.dungeon.sanctuaries![0]!;
    expect(sanct).toBeDefined();

    // Legitimate Floor 2 sanctuary save loads cleanly
    const validS = createMemoryStorage();
    expect(saveRunState(floor2, validS).ok).toBe(true);
    expect(loadRunSave(validS).status).toBe('ok');

    // 1. Walled-off / unreachable stairsPos -> permanent soft-lock -> MUST reject
    const s1 = createMemoryStorage();
    const { width, height, tiles, stairsPos } = floor2.dungeon;
    const walledTiles = [...tiles];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = stairsPos.x + dx;
      const ny = stairsPos.y + dy;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height) {
        walledTiles[ny * width + nx] = 'wall';
      }
    }
    writeTamperedRun(s1, {
      ...floor2,
      dungeon: {
        ...floor2.dungeon,
        tiles: walledTiles,
        encounters: floor2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        shrines: floor2.dungeon.shrines.map((sh) => ({ ...sh, claimed: true })),
        sanctuaries: floor2.dungeon.sanctuaries!.map((sa) => ({ ...sa, used: true })),
      },
    });
    expect(loadRunSave(s1).status).toBe('corrupted');

    // 2. tiles[stairsPos] === 'floor' instead of 'stairs_down' -> MUST reject
    const s2 = createMemoryStorage();
    const badStairsTiles = [...tiles];
    badStairsTiles[stairsPos.y * width + stairsPos.x] = 'floor';
    writeTamperedRun(s2, {
      ...floor2,
      dungeon: { ...floor2.dungeon, tiles: badStairsTiles },
    });
    expect(loadRunSave(s2).status).toBe('corrupted');

    // 3. Track B pendingSanctuaryId when playerPos !== sanctuary.pos -> MUST reject
    const s3 = createMemoryStorage();
    expect(floor2.dungeon.playerPos.x !== sanct.pos.x || floor2.dungeon.playerPos.y !== sanct.pos.y).toBe(
      true,
    );
    writeTamperedRun(s3, {
      ...floor2,
      pendingSanctuaryId: sanct.id,
    });
    expect(loadRunSave(s3).status).toBe('corrupted');

    // 4. Legitimate pendingSanctuaryId WHEN standing on visible/explored sanctuary.pos MUST load as 'ok'
    const s4 = createMemoryStorage();
    const sanctIdx = sanct.pos.y * floor2.dungeon.width + sanct.pos.x;
    const sanctVisible = [...floor2.dungeon.visible];
    const sanctExplored = [...floor2.dungeon.explored];
    sanctVisible[sanctIdx] = true;
    sanctExplored[sanctIdx] = true;
    writeTamperedRun(s4, {
      ...floor2,
      dungeon: {
        ...floor2.dungeon,
        playerPos: sanct.pos,
        visible: sanctVisible,
        explored: sanctExplored,
      },
      pendingSanctuaryId: sanct.id,
    });
    expect(loadRunSave(s4).status).toBe('ok');

    // 5. Track B sanctuary overlapping stairsPos -> MUST reject
    const s5 = createMemoryStorage();
    writeTamperedRun(s5, {
      ...floor2,
      dungeon: {
        ...floor2.dungeon,
        sanctuaries: [{ ...sanct, pos: stairsPos }],
      },
    });
    expect(loadRunSave(s5).status).toBe('corrupted');

    // 6. Track B sanctuaryMode: true on Floor 2 with sanctuaries === undefined -> MUST reject
    const s6 = createMemoryStorage();
    const { sanctuaries: _drop, ...dungeonWithoutSanctuaries } = floor2.dungeon;
    writeTamperedRun(s6, {
      ...floor2,
      dungeon: dungeonWithoutSanctuaries,
    });
    expect(loadRunSave(s6).status).toBe('corrupted');

    // 7. Unresolved encounter directly on playerPos in phase === 'explore' -> MUST reject
    const s7 = createMemoryStorage();
    writeTamperedRun(s7, {
      ...floor2,
      dungeon: {
        ...floor2.dungeon,
        encounters: floor2.dungeon.encounters.map((e, i) =>
          i === 0 ? { ...e, pos: floor2.dungeon.playerPos, resolved: false } : e,
        ),
      },
    });
    expect(loadRunSave(s7).status).toBe('corrupted');

    // 8. Battle with pactTargetUid: null despite living enemies OR empty enemyIntents OR active member row='back' -> MUST reject
    const battle = stepIntoEncounter(floor2, () => true);
    const s8a = createMemoryStorage();
    writeTamperedRun(s8a, {
      ...battle,
      battle: { ...battle.battle!, pactTargetUid: null },
    });
    expect(loadRunSave(s8a).status).toBe('corrupted');

    const s8b = createMemoryStorage();
    writeTamperedRun(s8b, {
      ...battle,
      battle: { ...battle.battle!, enemyIntents: [] },
    });
    expect(loadRunSave(s8b).status).toBe('corrupted');

    const s8c = createMemoryStorage();
    writeTamperedRun(s8c, {
      ...battle,
      party: {
        ...battle.party,
        members: battle.party.members.map((m, i) =>
          i === battle.party.activeIndex ? { ...m, row: 'back' as const } : m,
        ),
      },
    });
    expect(loadRunSave(s8c).status).toBe('corrupted');

    // 9. Floor 3 Boss floor with stairsUnlocked: false and walled-off boss -> MUST reject
    const floor3 = descendToFloor(1, 3);
    const bossEnc = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const f3Tiles = [...floor3.dungeon.tiles];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = bossEnc.pos.x + dx;
      const ny = bossEnc.pos.y + dy;
      if (nx >= 0 && ny >= 0 && nx < floor3.dungeon.width && ny < floor3.dungeon.height) {
        f3Tiles[ny * floor3.dungeon.width + nx] = 'wall';
      }
    }
    const s9 = createMemoryStorage();
    writeTamperedRun(s9, {
      ...floor3,
      dungeon: {
        ...floor3.dungeon,
        tiles: f3Tiles,
        encounters: floor3.dungeon.encounters.map((e) =>
          e.id === bossEnc.id ? e : { ...e, resolved: true },
        ),
        shrines: floor3.dungeon.shrines.map((sh) => ({ ...sh, claimed: true })),
      },
    });
    expect(loadRunSave(s9).status).toBe('corrupted');
  });

  // ---------------------------------------------------------------------------
  // [R10-P1-4] Fainted active ally MUST NOT promote bench ally into activeSkills/turnOrder/front pedestal
  // ---------------------------------------------------------------------------
  it('[R10-P1-4] fainted active ally emits empty activeSkills, excludes bench allies from turnOrder, and keeps active slot on front pedestal', () => {
    const base = createRun(20261128, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const battle = stepIntoEncounter(base, () => true);
    const faintedActiveBattle: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };

    const vm = projectRunStateToViewModel(faintedActiveBattle, { content: CONTENT_PACK });
    expect(vm.battle).not.toBeNull();
    // Must NOT project bench ally's skills as castable when activeIndex is fainted (sim rejects use_skill with no_active_creature)
    expect(vm.battle!.activeSkills).toEqual([]);
    // Must NOT place bench ally into turnOrder as isCurrent: true
    expect((vm.battle!.turnOrder ?? []).some((slot) => slot.side === 'ally')).toBe(false);
    // Front pedestal helper keeps fainted active ally (index 0) on front pedestal until switch_active
    expect(resolveBattleFrontAllyIndex(vm.battle!.allies)).toBe(0);
    // Onboarding hint must keep highlightAction: null (never pulse [J] while active is dead)
    const hint = resolveExploreOnboardingHint(faintedActiveBattle, vm, 0, false, CONTENT_PACK);
    expect(hint?.highlightAction).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // [R10-P2-5] evaluateWeaknessSkillGate honors modify_self_hp_cost_bp relics & highlightAction pulses [K]/[L]
  // ---------------------------------------------------------------------------
  it('[R10-P2-5] honors modify_self_hp_cost_bp relics (relic_crimson_chalice) for hp_pct weakness skills and pulses the actual [K]/[L] skill button', () => {
    const base = createRun(20261128, {
      starterParty: [{ speciesId: 'ember_pine' }, { speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
    });
    const battle = stepIntoEncounter(base, () => true);
    const lowHpActiveWithChalice: RunState = {
      ...battle,
      relics: [
        {
          id: 'relic_crimson_chalice',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m, i) =>
          i === 0 ? { ...m, hp: 7, maxHp: 100 } : m,
        ),
      },
      battle: {
        ...battle.battle!,
        enemies: battle.battle!.enemies.map((e) => ({ ...e, weakness: 0, hostility: 30 })),
      },
    };

    const vm = projectRunStateToViewModel(lowHpActiveWithChalice, { content: CONTENT_PACK });
    // Sanity: sim/HUD already mark [K] ember_sap (灼松饲焰, 8% * 35% = 3 HP < 7 HP) as castable
    expect(vm.battle!.activeSkills?.[1]?.castable).toBe(true);

    // 1. Active onboarding hint MUST coach [K] 灼松饲焰 with highlightAction === 'skill1' (NOT 'skill0' or '气血不足')!
    const hint = resolveExploreOnboardingHint(lowHpActiveWithChalice, vm, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.text).toContain('[K]');
    expect(hint!.text).toContain('灼松饲焰');
    expect(hint!.text).not.toContain('气血不足');
    expect(hint!.highlightAction).toBe('skill1');

    // 2. Bench check MUST also honor relic_crimson_chalice when ember_pine is on bench at hp=7/100!
    const benchState: RunState = {
      ...lowHpActiveWithChalice,
      party: {
        ...lowHpActiveWithChalice.party,
        activeIndex: 1,
        members: [
          { ...lowHpActiveWithChalice.party.members[0]!, row: 'back' },
          { ...lowHpActiveWithChalice.party.members[1]!, row: 'front' },
        ],
      },
    };
    const benchVm = projectRunStateToViewModel(benchState, { content: CONTENT_PACK });
    const benchAlly = findWeaknessBenchAlly(benchState, benchVm, CONTENT_PACK);
    expect(benchAlly).not.toBeNull();
    expect(benchAlly!.skillName).toBe('灼松饲焰');

    // 3. HUD MUST pulse skillBtn1 ([K]) and NOT skillBtn0 ([J]) when highlightAction === 'skill1'
    const dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      hud.update({ ...vm, onboarding: hint }, { isPreview: false });
      const actionBtns = dom.host.findAll((el) => el.className.includes('nc-battle-action-btn'));
      const fullText = (el: FakeEl): string =>
        el.children.length > 0 ? el.children.map(fullText).join('') : el.textContent;
      const btnJ = actionBtns.find((b) => fullText(b).includes('[J]'))!;
      const btnK = actionBtns.find((b) => fullText(b).includes('[K]'))!;
      expect(btnJ).toBeDefined();
      expect(btnK).toBeDefined();
      expect(btnJ.classList.contains('nc-btn--coach-pulse')).toBe(false);
      expect(btnK.classList.contains('nc-btn--coach-pulse')).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  // ---------------------------------------------------------------------------
  // RedTeam R1 follow-up: 4 P2 edge cases across [R10-P1-2] and [R10-P1-4]
  // ---------------------------------------------------------------------------
  it('[R10-RT1] aligns fallback baseBp=2500, bondCondition kind=none, [Tab] onboarding target, and fainted-active HUD [P] disable', () => {
    const base = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const battle = stepIntoEncounter(base, () => true);
    expect(battle.battle!.enemies.length).toBeGreaterThanOrEqual(2);

    // 1. Non-default target without content pack (missing basePactBp) MUST default to 2500 (25%), matching sim DEFAULT_BASE_PACT_BP
    const noContentVm = projectRunStateToViewModel(battle, { selectedTargetIndex: 1 });
    expect(noContentVm.battle!.binding!.breakdown.basePct).toBe(25);

    // 2. Non-default target whose SpeciesDef explicitly declares bondCondition: { kind: 'none' } MUST project conditionMet: true
    const foe1SpeciesId = battle.battle!.enemies[1]!.speciesId;
    const customPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === foe1SpeciesId ? { ...sp, bondCondition: { kind: 'none' as const } } : sp,
      ),
    };
    const noneCondVm = projectRunStateToViewModel(battle, {
      content: customPack,
      selectedTargetIndex: 1,
    });
    expect(noneCondVm.battle!.binding!.conditionMet).toBe(true);

    // 3. [Tab] to untouched Enemy 1 when Enemy 0 is weakened MUST coach battle_attack for Enemy 1 (NOT false battle_pact!)
    const splitState: RunState = {
      ...battle,
      battle: {
        ...battle.battle!,
        enemies: battle.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: Math.max(1, e.maxHp - 15), weakness: 1 }
            : { ...e, hp: e.maxHp, weakness: 0, hostility: 50 },
        ),
      },
    };
    const tabEnemy1Vm = projectRunStateToViewModel(splitState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(tabEnemy1Vm.battle!.binding!.targetInstanceId).toBe(splitState.battle!.enemies[1]!.uid);
    const tabHint = resolveExploreOnboardingHint(splitState, tabEnemy1Vm, 0, false, CONTENT_PACK);
    expect(tabHint).not.toBeNull();
    expect(tabHint!.mode).toBe('battle_attack');
    expect(tabHint!.highlightAction).not.toBe('pact');

    // 4. Fainted active ally MUST disable HUD [P] pact button (matching combat.ts no_active_creature)
    const faintedActiveBattle: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };
    const faintedVm = projectRunStateToViewModel(faintedActiveBattle, { content: CONTENT_PACK });
    const dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      hud.update(faintedVm, { isPreview: false });
      const pactBtn = dom.host
        .findAll((el) => el.className.includes('nc-battle-action-btn--pact'))[0];
      expect(pactBtn).toBeDefined();
      expect(pactBtn!.disabled).toBe(true);
    } finally {
      hud.destroy();
    }
  });
});
