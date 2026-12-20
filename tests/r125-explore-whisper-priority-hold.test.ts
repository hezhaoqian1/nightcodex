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
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type SimEvent,
  type TileKind,
  type TrapNode,
} from '../src/sim/index';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  EXPLORE_WHISPER_PRIORITY_HOLD_STEPS,
  createExploreWhisperPriorityHold,
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanWhisper(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty whisper`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
}

function buildOpenCorridorRun(
  seed: number,
  options?: {
    readonly traps?: readonly TrapNode[];
    readonly encounters?: readonly EncounterNode[];
    readonly trapMode?: boolean;
  },
): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    trapMode: options?.trapMode ?? true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    floorThemeMode: true,
    battleRewardMode: true,
  });

  const width = 12;
  const height = 7;
  const tiles: TileKind[] = Array.from({ length: width * height }, (_, idx) => {
    const x = idx % width;
    const y = Math.floor(idx / width);
    return x === 0 || y === 0 || x === width - 1 || y === height - 1 ? 'wall' : 'floor';
  });
  const visible = Array.from({ length: width * height }, () => true);
  const explored = Array.from({ length: width * height }, () => true);
  const dungeon: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles,
    visible,
    explored,
    playerPos: { x: 2, y: 3 },
    stairsPos: { x: 10, y: 3 },
    stairsUnlocked: true,
    rooms: [
      {
        id: 0,
        kind: 'spawn',
        x: 1,
        y: 1,
        width: 10,
        height: 5,
        center: { x: 6, y: 3 },
      },
    ],
    encounters: options?.encounters ? [...options.encounters] : [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    secretRooms: [],
    traps: options?.traps ? [...options.traps] : [],
  };
  return {
    ...base,
    dungeon,
  };
}

function makeMovedState(
  base: RunState,
  tick: number,
  stepsTaken: number,
  toX: number,
  toY: number,
  dir: Direction = 'right',
  extraEvents: readonly SimEvent[] = [],
): RunState {
  const fromX = dir === 'right' ? toX - 1 : dir === 'left' ? toX + 1 : toX;
  const fromY = dir === 'down' ? toY - 1 : dir === 'up' ? toY + 1 : toY;
  return {
    ...base,
    phase: 'explore',
    battle: null,
    tick,
    stats: {
      ...base.stats,
      stepsTaken,
    },
    dungeon: {
      ...base.dungeon,
      playerPos: { x: toX, y: toY },
    },
    lastEvents: [
      {
        type: 'moved',
        dir,
        from: { x: fromX, y: fromY },
        to: { x: toX, y: toY },
        floor: base.floor,
      },
      ...extraEvents,
    ],
  };
}

// =============================================================================
// Minimal Headless DOM Harness for ExploreScene E2E Test
// =============================================================================

class FakeEl {
  public readonly tagName: string;
  public nodeType = 1;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public parentNode: FakeEl | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) if (t) set.add(t);
      this.className = [...set].join(' ');
    },
    remove: (...tokens: string[]): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) set.delete(t);
      this.className = [...set].join(' ');
    },
    toggle: (token: string, force?: boolean): boolean => {
      const has = this.hasToken(token);
      const next = force !== undefined ? force : !has;
      if (next) this.classList.add(token);
      else this.classList.remove(token);
      return next;
    },
    contains: (token: string): boolean => this.hasToken(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    return true;
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public appendChild<T extends FakeEl>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public getContext(): null {
    return null;
  }
  public focus(): void {}
  public blur(): void {}
  public getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
  } {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public findByClass(token: string): FakeEl | null {
    if (this.hasToken(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found !== null) return found;
    }
    return null;
  }

  public querySelectorAll(): FakeEl[] {
    return [];
  }
}

function installMinimalBrowserGlobals(): () => void {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  const root = new FakeEl('html');
  const body = new FakeEl('body');
  root.appendChild(body);
  const doc = {
    documentElement: root,
    body,
    activeElement: body,
    createElement: (tag: string) => new FakeEl(tag),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const memStore = new Map<string, string>();
  const storage = {
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStore.set(k, String(v));
    },
    removeItem: (k: string) => {
      memStore.delete(k);
    },
    clear: () => {
      memStore.clear();
    },
  };
  const win = {
    document: doc,
    location: { search: '' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    localStorage: storage,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: '0' }),
  };

  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = win;
  (globalThis as { localStorage?: unknown }).localStorage = storage;

  return () => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
    if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  };
}

let cleanupGlobals: (() => void) | null = null;
afterEach(() => {
  cleanupGlobals?.();
  cleanupGlobals = null;
});

// =============================================================================
// [R124-Play-3 / R125] Explore Whisper Priority Hold Regression Suite
// =============================================================================

describe('[R124-Play-3 / R125] Explore Whisper Priority Hold', () => {
  it('holds spike_plate trap HP-loss whisper across the next 2 routine movement steps and resumes normal movement on step +3', () => {
    let current = buildOpenCorridorRun(16780, {
      traps: [
        {
          id: 'trap_spike_1',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });
    let muted = false;
    const source = createLiveViewModelSource(() => current, {
      content: CONTENT_PACK,
      getAudioMuted: () => muted,
    });

    // Initial boot whisper
    expect(source.getSnapshot().latestEventLine).toContain('踏入夜墟');

    // Step 1: step onto spike_plate trap at (3, 3)
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(current.lastEvents.some((ev) => ev.type === 'trap_triggered')).toBe(true);
    const trapVm = source.getSnapshot();
    const trapWhisper = trapVm.latestEventLine;
    assertCleanWhisper(trapWhisper, 'spike_plate trigger');
    expect(trapWhisper).toContain('踏中断刃石板');
    expect(trapWhisper).toContain('损血 -');

    // Idempotent re-reads (including audio mute toggle) on the same tick NEVER consume hold budget
    muted = true;
    expect(source.getSnapshot().latestEventLine).toBe(trapWhisper);
    muted = false;
    expect(source.getSnapshot().latestEventLine).toBe(trapWhisper);

    // Step +1 (routine move to (4, 3)): MUST hold trap whisper instead of overwriting with 向东行至
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(current.lastEvents.every((ev) => ev.type === 'moved')).toBe(true);
    const step1Vm = source.getSnapshot();
    expect(step1Vm.latestEventLine).toBe(trapWhisper);
    expect(step1Vm.latestEventLine).not.toContain('向东行至');

    // Step +2 (routine move to (5, 3)): MUST STILL hold trap whisper
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(current.lastEvents.every((ev) => ev.type === 'moved')).toBe(true);
    const step2Vm = source.getSnapshot();
    expect(step2Vm.latestEventLine).toBe(trapWhisper);
    expect(step2Vm.latestEventLine).not.toContain('向东行至');

    // Step +3 (routine move to (6, 3), >2 routine steps): hold expires, normal movement whisper resumes
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const step3Vm = source.getSnapshot();
    assertCleanWhisper(step3Vm.latestEventLine, 'post-hold movement resume');
    expect(step3Vm.latestEventLine).toContain('向东行至 (6, 3)');
  });

  it('holds corrode_snare hostility-spike whisper across 2 routine steps and resumes movement on step +3', () => {
    let current = buildOpenCorridorRun(16781, {
      traps: [
        {
          id: 'trap_corrode_1',
          kind: 'corrode_snare',
          pos: { x: 3, y: 3 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    source.getSnapshot();

    // Trigger corrode_snare trap (+hostility)
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const trapLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(trapLine, 'corrode_snare trigger');
    expect(trapLine).toContain('踏中蚀雾机关');
    expect(trapLine).toContain('本层敌意 +');

    // Step +1 & Step +2 preserve the hostility-spike whisper
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).toBe(trapLine);

    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).toBe(trapLine);

    // Step +3 resumes routine movement
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (6, 3)');
  });

  it('de-prioritizes repetitive same-distance chaser encounter_moved spam while holding a trap whisper, but immediately supersedes on a brand-new visible chase alert or boss adjacent warning', () => {
    const base = buildOpenCorridorRun(16782, {
      encounters: [
        {
          id: 'enc_already_chasing',
          speciesId: 'seal_tile',
          tier: 'common',
          pos: { x: 2, y: 3 },
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
        },
        {
          id: 'enc_idle_lurker',
          speciesId: 'corrode_bronze',
          tier: 'elite',
          pos: { x: 8, y: 3 },
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_boss_approaching',
          speciesId: 'corrode_fume',
          tier: 'boss',
          pos: { x: 5, y: 2 },
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
        },
      ],
    });

    // Make codex know these species so whisper displays their names cleanly
    const seededBase: RunState = {
      ...base,
      codex: {
        ...base.codex,
        entries: {
          ...base.codex.entries,
          seal_tile: { speciesId: 'seal_tile', seenCount: 1, pactedCount: 0, discoveredAffixes: [] },
          corrode_bronze: { speciesId: 'corrode_bronze', seenCount: 1, pactedCount: 0, discoveredAffixes: [] },
          corrode_fume: { speciesId: 'corrode_fume', seenCount: 1, pactedCount: 0, discoveredAffixes: [] },
        },
      },
    };

    let current: RunState = {
      ...seededBase,
      tick: 9,
      stats: { ...seededBase.stats, stepsTaken: 9 },
      dungeon: {
        ...seededBase.dungeon,
        playerPos: { x: 3, y: 3 },
      },
      lastEvents: [
        { type: 'moved', dir: 'right', from: { x: 2, y: 3 }, to: { x: 3, y: 3 }, floor: 1 },
        {
          type: 'trap_triggered',
          trapId: 'trap_spike_9',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          actorUid: seededBase.party.members[0]!.uid,
          damage: 6,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };

    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    const trapLine = source.getSnapshot().latestEventLine;
    expect(trapLine).toContain('#9 踏中断刃石板');

    // Step +1: already-chasing common mob moves to stay at distance 1 -> repetitive spam MUST NOT clobber trap whisper
    current = {
      ...makeMovedState(seededBase, 10, 10, 4, 3, 'right', [
        {
          type: 'encounter_moved',
          encounterId: 'enc_already_chasing',
          from: { x: 2, y: 3 },
          to: { x: 3, y: 3 },
          aiState: 'chasing',
        },
      ]),
      dungeon: {
        ...seededBase.dungeon,
        playerPos: { x: 4, y: 3 },
        encounters: seededBase.dungeon.encounters.map((e) =>
          e.id === 'enc_already_chasing' ? { ...e, pos: { x: 3, y: 3 } } : e,
        ),
      },
    };
    // Verify stateless projection WOULD have emitted the chaser spam
    expect(projectRunStateToViewModel(current, { content: CONTENT_PACK }).latestEventLine).toContain(
      '自西侧逼近 · 距 1 格',
    );
    expect(projectRunStateToViewModel(current, { content: CONTENT_PACK }).latestEventLine).not.toMatch(
      /\(\s*\d+\s*,\s*\d+\s*\)/,
    );
    // Stateful live source MUST preserve the held trap whisper!
    expect(source.getSnapshot().latestEventLine).toBe(trapLine);

    // Step +2: brand-new visible elite transitions from idle -> chasing -> MUST IMMEDIATELY supersede held trap whisper!
    current = {
      ...makeMovedState(seededBase, 11, 11, 5, 3, 'right', [
        {
          type: 'encounter_moved',
          encounterId: 'enc_idle_lurker',
          from: { x: 8, y: 3 },
          to: { x: 7, y: 3 },
          aiState: 'chasing',
        },
      ]),
      dungeon: {
        ...seededBase.dungeon,
        playerPos: { x: 5, y: 3 },
        encounters: seededBase.dungeon.encounters.map((e) =>
          e.id === 'enc_idle_lurker'
            ? { ...e, pos: { x: 7, y: 3 }, aiState: 'chasing' }
            : e,
        ),
      },
    };
    const newAlertLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(newAlertLine, 'new visible elite chase alert');
    expect(newAlertLine).toContain('精锐·铜蚀兽');
    expect(newAlertLine).toContain('自东侧逼近');
    expect(newAlertLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);

    // Trigger a fresh trap at tick 12 while boss is chasing at distance 2 (pos (6, 2) vs player (5, 3))
    current = {
      ...seededBase,
      tick: 12,
      stats: { ...seededBase.stats, stepsTaken: 12 },
      dungeon: {
        ...seededBase.dungeon,
        playerPos: { x: 5, y: 3 },
        encounters: seededBase.dungeon.encounters.map((e) =>
          e.id === 'enc_boss_approaching' ? { ...e, pos: { x: 6, y: 2 }, aiState: 'chasing' } : e,
        ),
      },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_ember_12',
          kind: 'ember_vent',
          pos: { x: 5, y: 3 },
          actorUid: seededBase.party.members[0]!.uid,
          damage: 4,
          chargeGained: 1,
          hostilityDelta: 0,
        },
      ],
    };
    const trap2Line = source.getSnapshot().latestEventLine;
    expect(trap2Line).toContain('#12 踏中余烬风口');

    // Boss closes in to adjacent (distance 2 -> distance 1) at tick 13 -> MUST supersede held trap whisper!
    current = {
      ...makeMovedState(seededBase, 13, 13, 6, 3, 'right', [
        {
          type: 'encounter_moved',
          encounterId: 'enc_boss_approaching',
          from: { x: 6, y: 2 },
          to: { x: 6, y: 2 },
          aiState: 'chasing',
        },
      ]),
      dungeon: {
        ...seededBase.dungeon,
        playerPos: { x: 6, y: 3 },
        encounters: seededBase.dungeon.encounters.map((e) =>
          e.id === 'enc_boss_approaching' ? { ...e, pos: { x: 6, y: 2 }, aiState: 'chasing' } : e,
        ),
      },
    };
    const bossAdjacentLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(bossAdjacentLine, 'boss adjacent supersede');
    expect(bossAdjacentLine).toContain('镇守·瘴蚀兽');
    expect(bossAdjacentLine).toContain('自北侧逼近');
    expect(bossAdjacentLine).toContain('距 1 格');
    expect(bossAdjacentLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);

    // Fog-hidden new chaser MUST NOT supersede a held trap whisper
    const fogVisible = seededBase.dungeon.visible.slice();
    const fogTileIdx = 3 * seededBase.dungeon.width + 9;
    fogVisible[fogTileIdx] = false;
    current = {
      ...seededBase,
      tick: 14,
      stats: { ...seededBase.stats, stepsTaken: 14 },
      dungeon: {
        ...seededBase.dungeon,
        visible: fogVisible,
        playerPos: { x: 6, y: 3 },
      },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_fog_14',
          kind: 'spike_plate',
          pos: { x: 6, y: 3 },
          actorUid: seededBase.party.members[0]!.uid,
          damage: 5,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const fogTrapLine = source.getSnapshot().latestEventLine;
    expect(fogTrapLine).toContain('#14 踏中断刃石板');

    current = {
      ...makeMovedState(seededBase, 15, 15, 7, 3, 'right', [
        {
          type: 'encounter_moved',
          encounterId: 'enc_hidden_in_fog',
          from: { x: 10, y: 3 },
          to: { x: 9, y: 3 },
          aiState: 'chasing',
        },
      ]),
      dungeon: {
        ...seededBase.dungeon,
        visible: fogVisible,
        playerPos: { x: 7, y: 3 },
        encounters: [
          ...seededBase.dungeon.encounters,
          {
            id: 'enc_hidden_in_fog',
            speciesId: 'corrode_bronze',
            tier: 'elite',
            pos: { x: 9, y: 3 },
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      },
    };
    expect(source.getSnapshot().latestEventLine).toBe(fogTrapLine);

    // [R125-R2 P1 Case B] Step +2: enc_hidden_in_fog steps OUT of fog onto visible tile (8, 3) -> MUST break held trap whisper!
    current = {
      ...makeMovedState(seededBase, 16, 16, 7, 3, 'right', [
        {
          type: 'encounter_moved',
          encounterId: 'enc_hidden_in_fog',
          from: { x: 9, y: 3 },
          to: { x: 8, y: 3 },
          aiState: 'chasing',
        },
      ]),
      dungeon: {
        ...seededBase.dungeon,
        visible: fogVisible,
        playerPos: { x: 7, y: 3 },
        encounters: [
          ...seededBase.dungeon.encounters,
          {
            id: 'enc_hidden_in_fog',
            speciesId: 'corrode_bronze',
            tier: 'elite',
            pos: { x: 8, y: 3 },
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      },
    };
    const emergedFromFogLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(emergedFromFogLine, 'fog mover emerges into visibility');
    expect(emergedFromFogLine).toContain('精锐·铜蚀兽');
    expect(emergedFromFogLine).toContain('自东侧逼近');
    expect(emergedFromFogLine).toContain('距 1 格');
    expect(emergedFromFogLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);

    // Direct tracker contract: EXPLORE_WHISPER_PRIORITY_HOLD_STEPS === 2 and reset() clears held state
    expect(EXPLORE_WHISPER_PRIORITY_HOLD_STEPS).toBe(2);
    const tracker = createExploreWhisperPriorityHold();
    expect(tracker.resolve(current, '#16 向东行至 (7, 3)')).toBe('#16 向东行至 (7, 3)');
    tracker.reset();
    expect(tracker.resolve(current, '#16 向东行至 (7, 3)')).toBe('#16 向东行至 (7, 3)');
  });

  it('immediately supersedes a held whisper when a second high-priority event, relic claim, floor descent, modal open, or battle entry occurs', () => {
    const base = buildOpenCorridorRun(16783);
    const relicId = CONTENT_PACK.relics[0]!.id;
    let current: RunState = {
      ...base,
      tick: 5,
      stats: { ...base.stats, stepsTaken: 5 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 't1',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 6,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    expect(source.getSnapshot().latestEventLine).toContain('#5 踏中断刃石板');

    // 1. Second trap on step +1 immediately supersedes and resets fresh 2-step hold window
    current = {
      ...base,
      tick: 6,
      stats: { ...base.stats, stepsTaken: 6 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 't2',
          kind: 'corrode_snare',
          pos: { x: 4, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 2,
          chargeGained: 0,
          hostilityDelta: 4,
        },
      ],
    };
    const secondTrapLine = source.getSnapshot().latestEventLine;
    expect(secondTrapLine).toContain('#6 踏中蚀雾机关');

    // Routine step +1 and +2 hold the SECOND trap
    current = makeMovedState(base, 7, 7, 5, 3);
    expect(source.getSnapshot().latestEventLine).toBe(secondTrapLine);
    current = makeMovedState(base, 8, 8, 6, 3);
    expect(source.getSnapshot().latestEventLine).toBe(secondTrapLine);

    // 2. Relic claim (shrine_claimed) immediately supersedes and holds for 2 routine steps
    current = {
      ...base,
      tick: 9,
      stats: { ...base.stats, stepsTaken: 8 },
      relics: [
        ...base.relics,
        { id: relicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      lastEvents: [
        { type: 'reward_chosen', optionIndex: 0 },
        { type: 'shrine_claimed', shrineId: 'sh_1', pos: { x: 6, y: 3 } },
      ],
    };
    const relicLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(relicLine, 'shrine_claimed');
    expect(relicLine).toContain(CONTENT_PACK.relics[0]!.name);

    current = makeMovedState(base, 10, 9, 7, 3);
    expect(source.getSnapshot().latestEventLine).toBe(relicLine);

    // 3. Opening a sanctuary modal immediately clears the held whisper and shows the modal prompt
    const withSanctuary: RunState = {
      ...base,
      tick: 11,
      stats: { ...base.stats, stepsTaken: 10 },
      pendingSanctuaryId: 'sanc_1',
      dungeon: {
        ...base.dungeon,
        sanctuaries: [{ id: 'sanc_1', pos: { x: 7, y: 3 }, used: false }],
      },
      lastEvents: [{ type: 'sanctuary_entered', sanctuaryId: 'sanc_1', pos: { x: 7, y: 3 } }],
    };
    current = withSanctuary;
    expect(source.getSnapshot().latestEventLine).toContain('憩息火盆');

    // Leaving sanctuary clears modal without resurrecting old relic hold -> next move is normal
    current = {
      ...base,
      tick: 12,
      stats: { ...base.stats, stepsTaken: 10 },
      lastEvents: [{ type: 'sanctuary_resolved', sanctuaryId: 'sanc_1', choice: 'leave', hostilityDelta: 0 }],
    };
    expect(source.getSnapshot().latestEventLine).toContain('暂留火盆');
    current = makeMovedState(base, 13, 11, 8, 3);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (8, 3)');

    // 4. Floor descent clears Floor 1 hold and holds the Floor 2 descent whisper for 2 routine steps
    current = {
      ...base,
      tick: 14,
      floor: 1,
      stats: { ...base.stats, stepsTaken: 12 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 't3',
          kind: 'spike_plate',
          pos: { x: 8, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 5,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    expect(source.getSnapshot().latestEventLine).toContain('#14 踏中断刃石板');

    const floor2Base: RunState = { ...base, floor: 2 };
    current = {
      ...floor2Base,
      tick: 15,
      stats: { ...base.stats, stepsTaken: 12 },
      lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
    };
    const descendLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(descendLine, 'floor_descended');
    expect(descendLine).toContain('第 2 层');

    current = makeMovedState(floor2Base, 16, 13, 3, 3);
    expect(source.getSnapshot().latestEventLine).toBe(descendLine);
    current = makeMovedState(floor2Base, 17, 14, 4, 3);
    expect(source.getSnapshot().latestEventLine).toBe(descendLine);
    current = makeMovedState(floor2Base, 18, 15, 5, 3);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (5, 3)');

    // 5. Entering battle immediately clears held whisper and never leaks back after battle
    current = {
      ...floor2Base,
      tick: 19,
      stats: { ...base.stats, stepsTaken: 16 },
      lastEvents: [
        {
          type: 'corrode_tide_surge',
          pos: { x: 5, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 3,
          floorTurn: 10,
        },
      ],
    };
    expect(source.getSnapshot().latestEventLine).toContain('蚀潮涌漫');

    current = {
      ...floor2Base,
      phase: 'battle',
      tick: 20,
      stats: { ...base.stats, stepsTaken: 17 },
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: 'enc_b',
          speciesId: 'seal_tile',
          tier: 'common',
          initiatedBy: 'player',
        },
      ],
    };
    expect(source.getSnapshot().latestEventLine).toContain('迎面遭遇');

    // Return to explore with routine move -> pre-battle corrode_tide_surge MUST NOT resurrect
    current = makeMovedState(floor2Base, 21, 18, 6, 3);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (6, 3)');
  });

  it('holds sanctuary, vault, altar, elite_trial, secret_room, battle_reward_claimed, stele_brazier_ignited, fled, and boss_locks_stairs across 2 routine steps', () => {
    const base = buildOpenCorridorRun(16784);
    const relicId = CONTENT_PACK.relics[1]!.id;
    const cases: readonly {
      readonly label: string;
      readonly events: readonly SimEvent[];
      readonly expectToken: string;
    }[] = [
      {
        label: 'sanctuary_resolved(kindle)',
        events: [{ type: 'sanctuary_resolved', sanctuaryId: 's1', choice: 'kindle', hostilityDelta: 10 }],
        expectToken: '燃灯疗伤',
      },
      {
        label: 'vault_resolved(plunder)',
        events: [{ type: 'vault_resolved', vaultId: 'v1', choice: 'plunder', relicId, hostilityDelta: 8, alertedEncounterIds: [] }],
        expectToken: '破印夺珍',
      },
      {
        label: 'altar_resolved(vitality_boost)',
        events: [{ type: 'altar_resolved', altarId: 'a1', kind: 'vitality_pact', choice: 'offer', hpSacrificed: 8, effect: 'vitality_boost', maxHpBonus: 12, atkBonus: 3 }],
        expectToken: '命脉血契已成',
      },
      {
        label: 'elite_trial_resolved(accept)',
        events: [{ type: 'elite_trial_resolved', eliteTrialId: 'et1', kind: 'iron_gauntlet', rewardKind: 'rare_relic', choice: 'accept', relicId }],
        expectToken: '铁壁试炼告捷',
      },
      {
        label: 'secret_room_revealed',
        events: [{ type: 'secret_room_revealed', secretRoomId: 'sr1', kind: 'relic_cache', crackedWallPos: { x: 4, y: 2 }, pos: { x: 4, y: 1 } }],
        expectToken: '隐秘暗室',
      },
      {
        label: 'secret_room_claimed',
        events: [{ type: 'secret_room_claimed', secretRoomId: 'sr1', kind: 'relic_cache', pos: { x: 4, y: 1 }, relicId }],
        expectToken: CONTENT_PACK.relics[1]!.name,
      },
      {
        label: 'battle_reward_claimed',
        events: [{ type: 'battle_reward_claimed', encounterId: 'e1', source: 'elite', relicId }],
        expectToken: '战利择遗',
      },
      {
        label: 'stele_brazier_ignited',
        events: [{ type: 'stele_brazier_ignited', brazierId: 'b1', pos: { x: 4, y: 3 }, lightRadius: 6, durationTurns: 6, alertedEncounterIds: [], floorTurn: 4 }],
        expectToken: '残碑引雾灯已燃',
      },
      {
        label: 'fled(succeeded:true)',
        events: [{ type: 'fled', succeeded: true, hostilityDelta: 10 }, { type: 'phase_changed', from: 'battle', to: 'explore' }],
        expectToken: '撤退脱战',
      },
      {
        label: 'boss_locks_stairs',
        events: [{ type: 'action_ignored', inputType: 'descend', reason: 'boss_locks_stairs' }],
        expectToken: '石阶仍处于封印状态',
      },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i]!;
      let current: RunState = {
        ...base,
        seed: 16784 + i,
        tick: 10,
        stats: { ...base.stats, stepsTaken: 10 },
        lastEvents: tc.events,
      };
      const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
      const heldLine = source.getSnapshot().latestEventLine;
      assertCleanWhisper(heldLine, tc.label);
      expect(heldLine, tc.label).toContain(tc.expectToken);

      // Routine steps +1 and +2 preserve the high-priority whisper
      current = makeMovedState({ ...base, seed: 16784 + i }, 11, 11, 4, 3);
      expect(source.getSnapshot().latestEventLine, `${tc.label} step +1`).toBe(heldLine);
      current = makeMovedState({ ...base, seed: 16784 + i }, 12, 12, 5, 3);
      expect(source.getSnapshot().latestEventLine, `${tc.label} step +2`).toBe(heldLine);

      // Routine step +3 resumes normal movement
      current = makeMovedState({ ...base, seed: 16784 + i }, 13, 13, 6, 3);
      expect(source.getSnapshot().latestEventLine, `${tc.label} step +3`).toContain('向东行至 (6, 3)');
    }
  });

  it('clears held whisper cleanly on run restart (same or new seed), different runId, different floor, backward tick, and bare stubs with zero leakage', () => {
    // 1. Same-seed restart via real step({ type: 'restart' })
    let current = buildOpenCorridorRun(16785, {
      traps: [
        {
          id: 'trap_1',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    source.getSnapshot();
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).toContain('踏中断刃石板');

    // Restart with the EXACT SAME seed
    current = step(current, { type: 'restart', seed: 16785 }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).not.toContain('踏中断刃石板');

    // Rebuild open corridor on same seed at tick 1 -> MUST show normal movement, zero leakage
    current = makeMovedState(buildOpenCorridorRun(16785), 1, 1, 3, 3);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (3, 3)');

    // 2. Different runId on otherwise identical seed/floor/tick progression clears hold immediately
    const runABase = buildOpenCorridorRun(16786);
    current = {
      ...runABase,
      tick: 10,
      stats: { ...runABase.stats, stepsTaken: 10 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 't_runA',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          actorUid: runABase.party.members[0]!.uid,
          damage: 6,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
      ...({ runId: 'run-A' } as object),
    } as RunState;
    expect(source.getSnapshot().latestEventLine).toContain('踏中断刃石板');

    current = {
      ...makeMovedState(runABase, 11, 11, 4, 3),
      ...({ runId: 'run-B' } as object),
    } as RunState;
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (4, 3)');

    // 3. Different floor without floor_descended event clears prior floor hold immediately
    current = {
      ...runABase,
      floor: 1,
      tick: 20,
      stats: { ...runABase.stats, stepsTaken: 20 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 't_f1',
          kind: 'corrode_snare',
          pos: { x: 3, y: 3 },
          actorUid: runABase.party.members[0]!.uid,
          damage: 2,
          chargeGained: 0,
          hostilityDelta: 4,
        },
      ],
    };
    expect(source.getSnapshot().latestEventLine).toContain('踏中蚀雾机关');

    current = makeMovedState({ ...runABase, floor: 2 }, 21, 21, 4, 3);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (4, 3)');

    // 4. Bare / malformed stub with NaN/null fields never throws and leaks nothing
    current = {
      phase: 'explore',
      seed: Number.NaN,
      tick: Number.NaN,
      floor: Number.NaN,
      lastEvents: [null, { type: 'moved', dir: 'left', to: { x: 1, y: 1 } }],
    } as unknown as RunState;
    expect(() => source.getSnapshot()).not.toThrow();
    const bareLine = source.getSnapshot().latestEventLine;
    expect(bareLine).toContain('向西行至 (1, 1)');
    expect(bareLine).not.toContain('NaN');
    expect(bareLine).not.toContain('undefined');
  });

  it('preserves 100% backwards-compatible pure movement whispers (east/west/south/north) when no high-priority event is held, and replays deterministically', () => {
    const runTrace = (): readonly (string | null | undefined)[] => {
      let current = buildOpenCorridorRun(16787, {
        traps: [
          {
            id: 't_replay',
            kind: 'spike_plate',
            pos: { x: 4, y: 3 },
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      });
      const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
      const lines: Array<string | null | undefined> = [source.getSnapshot().latestEventLine];
      const dirs: readonly Direction[] = ['right', 'right', 'right', 'down', 'left', 'up'];
      for (const dir of dirs) {
        current = step(current, { type: 'move', dir }, CONTENT_PACK);
        lines.push(source.getSnapshot().latestEventLine);
      }
      return lines;
    };

    const traceA = runTrace();
    const traceB = runTrace();
    expect(traceA).toEqual(traceB);

    // Step 1 (pure move east with no trap yet) MUST keep exact 向东行至 behavior
    expect(traceA[1]).toContain('向东行至 (3, 3)');
    // Step 2 triggers spike_plate trap at (4, 3)
    expect(traceA[2]).toContain('踏中断刃石板');
    // Step 3 (move east to (5, 3)) & Step 4 (move south to (5, 4)) hold the trap whisper
    expect(traceA[3]).toBe(traceA[2]);
    expect(traceA[4]).toBe(traceA[2]);
    // Step 5 (move west to (4, 4), 3rd routine step) resumes normal 向西行至 whisper
    expect(traceA[5]).toContain('向西行至 (4, 4)');
    // Step 6 (move north to (4, 3)) shows 向北行至
    expect(traceA[6]).toContain('向北行至 (4, 3)');
  });

  it('propagates held explore trap whisper end-to-end through ExploreScene into .nc-whisper-bar across 2 routine dispatches', () => {
    cleanupGlobals = installMinimalBrowserGlobals();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      dispatch(input: { type: 'move'; dir: Direction }): void;
      refreshViewModel(): void;
      runState: RunState | null;
      currentVm: { readonly latestEventLine?: string | null };
    };

    try {
      scene.create();
      scene.runState = buildOpenCorridorRun(16788, {
        traps: [
          {
            id: 'scene_trap_1',
            kind: 'spike_plate',
            pos: { x: 3, y: 3 },
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      });
      scene.refreshViewModel();

      const whisperBar = uiContainer.findByClass('nc-whisper-bar');
      expect(whisperBar).not.toBeNull();

      // Trigger trap at (3, 3)
      scene.dispatch({ type: 'move', dir: 'right' });
      const trapLine = scene.currentVm.latestEventLine ?? '';
      assertCleanWhisper(trapLine, 'ExploreScene trap trigger');
      expect(trapLine).toContain('踏中断刃石板');
      expect(whisperBar!.textContent).toBe(trapLine);

      // Routine move +1 to (4, 3): .nc-whisper-bar MUST retain trap whisper
      scene.dispatch({ type: 'move', dir: 'right' });
      expect(scene.currentVm.latestEventLine).toBe(trapLine);
      expect(whisperBar!.textContent).toBe(trapLine);

      // Routine move +2 to (5, 3): .nc-whisper-bar MUST STILL retain trap whisper
      scene.dispatch({ type: 'move', dir: 'right' });
      expect(scene.currentVm.latestEventLine).toBe(trapLine);
      expect(whisperBar!.textContent).toBe(trapLine);

      // Routine move +3 to (6, 3): resumes movement whisper
      scene.dispatch({ type: 'move', dir: 'right' });
      expect(scene.currentVm.latestEventLine ?? '').toContain('向东行至 (6, 3)');
      expect(whisperBar!.textContent).toContain('向东行至 (6, 3)');
    } finally {
      scene.dispose();
    }
  });

  it('[R125-R2 P1 Case A] does not poison knownChasingIds with fog-hidden vault-alerted chasers so their first-ever visible emergence breaks the held whisper', () => {
    const base = buildOpenCorridorRun(16789);
    const relicId = CONTENT_PACK.relics[0]!.id;
    const fogVisible = base.dungeon.visible.slice();
    // Hide (6, 3) in fog while (5, 3) is visible (player at (4, 3))
    fogVisible[3 * base.dungeon.width + 6] = false;

    const fogElite: EncounterNode = {
      id: 'enc_vault_fog_elite',
      speciesId: 'corrode_bronze',
      tier: 'elite',
      pos: { x: 6, y: 3 },
      aiState: 'chasing',
      aggroRadius: 5,
      resolved: false,
    };

    const codexKnown: RunState['codex'] = {
      ...base.codex,
      entries: {
        ...base.codex.entries,
        corrode_bronze: {
          speciesId: 'corrode_bronze',
          seenCount: 1,
          pactedCount: 0,
          discoveredAffixes: [],
        },
      },
    };

    // Tick 10: vault_resolved(plunder) alerts fog-hidden chasing elite at (6, 3)
    let current: RunState = {
      ...base,
      codex: codexKnown,
      tick: 10,
      stats: { ...base.stats, stepsTaken: 10 },
      dungeon: {
        ...base.dungeon,
        visible: fogVisible,
        playerPos: { x: 4, y: 3 },
        encounters: [fogElite],
      },
      lastEvents: [
        {
          type: 'vault_resolved',
          vaultId: 'vault_fog_1',
          choice: 'plunder',
          relicId,
          hostilityDelta: 8,
          alertedEncounterIds: [fogElite.id],
        },
      ],
    };

    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    const vaultLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(vaultLine, 'vault plunder with fog-alerted elite');
    expect(vaultLine).toContain('破印夺珍');

    // Tick 11: the fog-hidden chasing elite steps OUT of fog onto visible tile (5, 3) at dist 1 -> MUST break held vault whisper!
    current = {
      ...base,
      codex: codexKnown,
      tick: 11,
      stats: { ...base.stats, stepsTaken: 11 },
      dungeon: {
        ...base.dungeon,
        visible: fogVisible,
        playerPos: { x: 4, y: 3 },
        encounters: [{ ...fogElite, pos: { x: 5, y: 3 }, aiState: 'chasing' }],
      },
      lastEvents: [
        {
          type: 'moved',
          dir: 'right',
          from: { x: 3, y: 3 },
          to: { x: 4, y: 3 },
          floor: 1,
        },
        {
          type: 'encounter_moved',
          encounterId: fogElite.id,
          from: { x: 6, y: 3 },
          to: { x: 5, y: 3 },
          aiState: 'chasing',
        },
      ],
    };

    const firstSightingLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(firstSightingLine, 'vault fog elite first visible sighting');
    expect(firstSightingLine).not.toBe(vaultLine);
    expect(firstSightingLine).toContain('精锐·铜蚀兽');
    expect(firstSightingLine).toContain('自东侧逼近');
    expect(firstSightingLine).toContain('距 1 格');
    expect(firstSightingLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);
  });

  it('[R125-R2 P2] preserves held whisper without burning hold steps on silent action_ignored keypresses, while clearing held whisper on non-silent action_ignored errors', () => {
    let current = buildOpenCorridorRun(16790, {
      traps: [
        {
          id: 'trap_p2_1',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    source.getSnapshot();

    // Step 1: trigger spike_plate trap at (3, 3)
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const trapLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(trapLine, 'p2 trap trigger');
    expect(trapLine).toContain('踏中断刃石板');

    // Silent action_ignored #1: pressing [1] on already-active lead (member_already_active -> formatLatestWhisper === null)
    current = step(current, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(
      current.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'member_already_active',
      ),
    ).toBe(true);
    expect(projectRunStateToViewModel(current, { content: CONTENT_PACK }).latestEventLine).toBeNull();
    // Held whisper MUST be preserved!
    expect(source.getSnapshot().latestEventLine).toBe(trapLine);

    // Silent action_ignored #2: pressing descend off-stairs (not_on_stairs -> formatLatestWhisper === null)
    current = step(current, { type: 'descend' }, CONTENT_PACK);
    expect(
      current.lastEvents.some((ev) => ev.type === 'action_ignored' && ev.reason === 'not_on_stairs'),
    ).toBe(true);
    expect(source.getSnapshot().latestEventLine).toBe(trapLine);

    // Neither silent action_ignored burned a routine movement hold step: BOTH move +1 AND move +2 still hold trapLine!
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).toBe(trapLine);

    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).toBe(trapLine);

    // Routine move +3 finally expires the 2-step hold and resumes movement text
    current = step(current, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (6, 3)');

    // Non-silent action_ignored (e.g. sight_pact_no_effect or insufficient_hp with real error text) MUST clear hold and show error whisper
    const base = buildOpenCorridorRun(16791);
    current = {
      ...base,
      tick: 10,
      stats: { ...base.stats, stepsTaken: 10 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_p2_2',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 6,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const trap2Line = source.getSnapshot().latestEventLine;
    expect(trap2Line).toContain('#10 踏中断刃石板');

    current = {
      ...base,
      tick: 11,
      stats: { ...base.stats, stepsTaken: 10 },
      lastEvents: [
        {
          type: 'action_ignored',
          inputType: 'choose_altar',
          reason: 'sight_pact_no_effect',
        },
      ],
    };
    const errorLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(errorLine, 'non-silent action_ignored sight_pact_no_effect');
    expect(errorLine).toContain('视野已满且全层探明，无需献血');

    // Subsequent routine move shows normal movement (prior trap hold was cleared, never resurrected)
    current = makeMovedState(base, 12, 11, 4, 3);
    expect(source.getSnapshot().latestEventLine).toContain('向东行至 (4, 3)');

    // Also verify insufficient_hp clears a held whisper and surfaces the HP error
    current = {
      ...base,
      tick: 13,
      stats: { ...base.stats, stepsTaken: 12 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_p2_3',
          kind: 'corrode_snare',
          pos: { x: 4, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 2,
          chargeGained: 0,
          hostilityDelta: 4,
        },
      ],
    };
    expect(source.getSnapshot().latestEventLine).toContain('#13 踏中蚀雾机关');

    current = {
      ...base,
      tick: 14,
      stats: { ...base.stats, stepsTaken: 12 },
      lastEvents: [
        {
          type: 'action_ignored',
          inputType: 'choose_altar',
          reason: 'insufficient_hp',
        },
      ],
    };
    const hpErrorLine = source.getSnapshot().latestEventLine;
    assertCleanWhisper(hpErrorLine, 'non-silent action_ignored insufficient_hp');
    expect(hpErrorLine).toContain('气血不足全额血祭，无法献血立契');

    // Direct tracker check: whitespace-only rawWhisper on urgent chase alert must NOT break held whisper
    const tracker = createExploreWhisperPriorityHold();
    const trapState: RunState = {
      ...base,
      tick: 20,
      stats: { ...base.stats, stepsTaken: 20 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 't_ws',
          kind: 'spike_plate',
          pos: { x: 3, y: 3 },
          actorUid: base.party.members[0]!.uid,
          damage: 5,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    expect(tracker.resolve(trapState, '#20 踏中断刃石板 · 檐鸣兽损血 -5')).toBe(
      '#20 踏中断刃石板 · 檐鸣兽损血 -5',
    );
    const wsChaseState = makeMovedState(base, 21, 21, 4, 3, 'right', [
      {
        type: 'encounter_moved',
        encounterId: 'enc_ws_new',
        from: { x: 6, y: 3 },
        to: { x: 5, y: 3 },
        aiState: 'chasing',
      },
    ]);
    expect(tracker.resolve(wsChaseState, '   ')).toBe('#20 踏中断刃石板 · 檐鸣兽损血 -5');
  });
});
